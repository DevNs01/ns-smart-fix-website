import assert from 'node:assert/strict';
import test from 'node:test';
import adminAuth from '../api/admin-auth.js';
import { mountPortalCaptcha } from '../src/admin-captcha.js';
import { fixtureToken } from './fixtures/portal-auth.mjs';

test('the portal forwards a fresh CAPTCHA token for both public Auth routes', async t => {
  const env = {
    SUPABASE_URL:'https://portal-fixture.supabase.co',
    SUPABASE_PUBLISHABLE_KEY:'test-publishable-key-portal',
    SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key-portal'
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const authRequests = [];
  let authFailure;
  const profile = { id:'10000000-0000-4000-8000-000000000001', full_name:'Test Staff', role:'staff', is_active:true };
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, env.SUPABASE_URL);
    if (url.pathname === '/rest/v1/rpc/consume_admin_auth_rate_limit') {
      return Response.json([{ allowed:true, remaining:7, retry_after:0 }]);
    }
    if (url.pathname === '/rest/v1/rpc/portal_session_idle') return Response.json(300000);
    if (url.pathname === '/rest/v1/profiles') return Response.json([profile]);
    if (url.pathname === '/auth/v1/user' && options.method !== 'PUT') return Response.json({ id:profile.id });
    authRequests.push({ path:url.pathname, body:JSON.parse(options.body) });
    if (authFailure) return Response.json(authFailure, { status:400 });
    if (url.pathname === '/auth/v1/token') {
      assert.equal(url.searchParams.get('grant_type'), 'password');
      return Response.json({ access_token:fixtureToken(profile.id,'aal1'), refresh_token:'test-refresh', user:{ id:profile.id } });
    }
    assert.equal(url.pathname, '/auth/v1/recover');
    return Response.json({});
  });

  async function post(action, body) {
    const response = { headers:{}, setHeader(key,value) { this.headers[key]=value; }, end(value) { this.body=JSON.parse(value); } };
    await adminAuth({
      method:'POST', url:`/api/admin-auth?action=${action}`,
      headers:{ host:'localhost', origin:'http://localhost' }, body
    }, response);
    return response;
  }

  const email = 'staff@example.invalid';
  const password = 'fixture-password';
  for (const action of ['login','recover']) {
    const missing = await post(action, {email,password});
    assert.equal(missing.statusCode,400);
    assert.match(missing.body.error,/security check/);
  }
  assert.equal(authRequests.length,0);
  const login = await post('login', { email, password, captchaToken:'sign-in-fixture' });
  assert.equal(login.statusCode,200);
  assert.deepEqual(login.body.profile,profile);
  assert.equal(login.body.mfaRequired,true);
  assert.ok(login.headers['Set-Cookie'].every(cookie=>cookie.includes('HttpOnly')));
  assert.equal((await post('recover', { email, captchaToken:'recovery-fixture' })).statusCode,200);
  assert.deepEqual(authRequests, [
    { path:'/auth/v1/token', body:{ email, password, gotrue_meta_security:{ captcha_token:'sign-in-fixture' } } },
    { path:'/auth/v1/recover', body:{ email, gotrue_meta_security:{ captcha_token:'recovery-fixture' } } }
  ]);

  authFailure = { error_code:'captcha_failed' };
  assert.equal((await post('login',{email,password,captchaToken:'expired-fixture'})).statusCode,400);
  assert.equal((await post('recover',{email,captchaToken:'expired-fixture'})).statusCode,400);
  authFailure = { code:'user_not_found' };
  assert.deepEqual((await post('recover',{email,captchaToken:'recovery-fixture'})).body,{ok:true});
  authFailure = { error_code:'weak_password' };
  const weak = await post('update-password',{ accessToken:fixtureToken(profile.id,'aal1'),password:'fixture-long-password' });
  assert.equal(weak.statusCode,400);
  assert.match(weak.body.error,/stronger password/);
});

test('the portal CAPTCHA widget retries loading and consumes each token once', async t => {
  let fetches = 0;
  t.mock.method(globalThis,'fetch',async url => {
    assert.equal(url,'/api/security-config');
    fetches++;
    return fetches === 1 ? new Response(null,{status:503}) : Response.json({ siteKey:'fixture-public-site-key' });
  });
  let options;
  let resetCount = 0;
  let removed = false;
  globalThis.window = { turnstile:{
    render(container, config) { options=config; return 'widget-id'; },
    reset(id) { assert.equal(id,'widget-id'); resetCount++; },
    remove(id) { assert.equal(id,'widget-id'); removed=true; }
  } };
  t.after(() => { delete globalThis.window; });
  const container = { clientWidth:280, isConnected:true };
  const status = { textContent:'', hidden:true };
  const captcha = mountPortalCaptcha({
    querySelector(selector) { return selector === '[data-auth-captcha]' ? container : status; }
  }, 'staff_login');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(status.textContent,/could not load/);
  assert.equal(captcha.takeToken(),'');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(options.sitekey,'fixture-public-site-key');
  assert.equal(options.action,'staff_login');
  assert.equal(options.size,'compact');
  options.callback('fresh-fixture');
  assert.equal(captcha.takeToken(),'fresh-fixture');
  assert.equal(captcha.takeToken(),'');
  options.callback('expired-fixture');
  options['expired-callback']();
  assert.equal(captcha.takeToken(),'');
  captcha.reset();
  assert.equal(resetCount,1);
  captcha.dispose();
  captcha.reset();
  assert.equal(removed,true);
  assert.equal(resetCount,1);
});
