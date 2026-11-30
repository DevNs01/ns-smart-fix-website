import assert from 'node:assert/strict';
import test from 'node:test';
import adminAuth from '../api/admin-auth.js';
import { monitorPortalIdle } from '../src/admin-idle.js';
import { fixtureFactor, fixtureSessionId, fixtureToken } from './fixtures/portal-auth.mjs';

test('portal inactivity is checked before serving staff data or renewing activity', async t => {
  const settings = {
    SUPABASE_URL:'https://idle-fixture.supabase.co',
    SUPABASE_PUBLISHABLE_KEY:'test-public-key-portal-idle',
    SUPABASE_SERVICE_ROLE_KEY:'test-service-key-portal-idle'
  };
  const old = Object.fromEntries(Object.keys(settings).map(key=>[key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key,value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const subject = '10000000-0000-4000-8000-000000000001';
  const token = fixtureToken(subject);
  const actions = [];
  let remaining = 300000;
  let localSignOuts = 0;
  let protectedReads = 0;
  t.mock.method(globalThis,'fetch',async (endpoint,options={})=>{
    const url = new URL(endpoint);
    if (url.pathname === '/auth/v1/user') return Response.json({id:subject,factors:[fixtureFactor]});
    if (url.pathname === '/rest/v1/profiles') return Response.json([{id:subject,role:'staff',is_active:true}]);
    if (url.pathname === '/rest/v1/rpc/portal_session_idle') {
      assert.equal(options.headers.apikey,settings.SUPABASE_SERVICE_ROLE_KEY);
      const payload = JSON.parse(options.body);
      assert.equal(payload.p_session_id,fixtureSessionId);
      assert.equal(payload.p_user_id,subject);
      actions.push(payload);
      return Response.json(remaining);
    }
    if (url.pathname === '/rest/v1/company_settings') {
      protectedReads++;
      return Response.json([{company_name:'Test Business'}]);
    }
    if (url.pathname === '/auth/v1/logout') {
      assert.equal(url.searchParams.get('scope'),'local');
      localSignOuts++;
      return new Response(null,{status:204});
    }
    throw new Error('Unexpected provider operation');
  });
  async function call(action,body) {
    const response = { headers:{}, setHeader(k,v) { this.headers[k]=v; }, end(value) { this.body=JSON.parse(value); } };
    await adminAuth({
      url:`/api/admin-auth?action=${action}`, method:body?'POST':'GET',
      headers:{host:'localhost',origin:'http://localhost',cookie:`ns_admin_access=${token}`}, body
    },response);
    return response;
  }
  assert.equal((await call('session')).body.idleRemainingMs,300000);
  assert.equal((await call('activity',{activityAgeMs:3700})).statusCode,200);
  assert.equal((await call('activity',{activityAgeMs:-1})).statusCode,400);
  assert.equal((await call('settings')).statusCode,200);
  assert.deepEqual(actions.map(x=>[x.p_action,x.p_activity_age_ms]),[['check',0],['touch',3700],['check',0]]);
  remaining = null;
  const expired = await call('settings');
  assert.equal(expired.statusCode,401);
  assert.equal(expired.body.code,'session_idle');
  assert.ok(expired.headers['Set-Cookie'].every(cookie=>cookie.includes('Max-Age=0')));
  assert.equal((await call('activity',{activityAgeMs:0})).statusCode,401);
  assert.equal(localSignOuts,2);
  assert.equal(protectedReads,1);
});

function mockBrowser(t) {
  function target() {
    const listeners = new Map();
    return {
      addEventListener(name,callback) { listeners.set(name,callback); },
      removeEventListener(name) { listeners.delete(name); },
      emit(name,event) { listeners.get(name)?.(event); }
    };
  }
  globalThis.document = { ...target(), hidden:false };
  globalThis.window = target();
  t.after(() => { delete globalThis.document; delete globalThis.window; });
  t.mock.timers.enable({ apis:['Date','setTimeout'],now:new Date('2026-11-30T10:00:00Z') });
}

test('trusted activity extends the timer and synthetic events leave an idle portal alone', async t => {
  mockBrowser(t);
  const calls = [];
  const locks = [];
  const expirations = [];
  const stop = monitorPortalIdle(300000,{
    checkSession:async()=>{throw Object.assign(new Error('expired'),{status:401});},
    recordActivity:async age=>{calls.push(age); return {idleRemainingMs:300000-age};},
    lockPortal:value=>locks.push(value),
    onExpired:value=>expirations.push(value)
  });
  t.after(stop);
  t.mock.timers.tick(60000);
  document.emit('keydown',{isTrusted:false});
  assert.equal(calls.length,0);
  document.emit('keydown',{isTrusted:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[0]);
  t.mock.timers.tick(299999);
  assert.deepEqual(expirations,[]);
  t.mock.timers.tick(1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(locks,[true]);
  assert.deepEqual(expirations,[true]);
});

test('an inactive tab checks the shared deadline before signing out', async t => {
  mockBrowser(t);
  const locks = [];
  const expirations = [];
  let checks = 0;
  const stop = monitorPortalIdle(300000,{
    checkSession:async()=> {
      if (++checks === 1) return {idleRemainingMs:60000};
      throw Object.assign(new Error('expired'),{status:401});
    },
    recordActivity:async()=>{throw new Error('The tab was inactive');},
    lockPortal:value=>locks.push(value),
    onExpired:value=>expirations.push(value)
  });
  t.after(stop);
  t.mock.timers.tick(300000);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(locks,[true,false]);
  assert.deepEqual(expirations,[]);
  t.mock.timers.tick(60000);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(expirations,[true]);
});
