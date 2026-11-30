import assert from 'node:assert/strict';
import test from 'node:test';
import adminAuth from '../api/admin-auth.js';
import { fixtureFactor, fixtureToken } from './fixtures/portal-auth.mjs';

test('staff must verify an authenticator before accessing protected routes', async t => {
  const settings = {
    SUPABASE_URL:'https://mfa-fixture.supabase.co',
    SUPABASE_PUBLISHABLE_KEY:'test-publishable-key-mfa',
    SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key-mfa'
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key,process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const subject = '10000000-0000-4000-8000-000000000001';
  const challengeId = '30000000-0000-4000-8000-000000000001';
  const passwordSession = fixtureToken(subject,'aal1');
  const verifiedSession = fixtureToken(subject);
  const wrongSubject = fixtureToken('10000000-0000-4000-8000-000000000002');
  const profile = { id:subject, full_name:'Test Staff', role:'staff', is_active:true };
  const mockQr = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2"/></svg>';
  const mockSecret = 'ABCDEFGHIJKLMNOP';
  let factors = [];
  let issuerToken = verifiedSession;
  let protectedReads = 0;
  let enrollments = 0;
  let passwordChanges = 0;

  t.mock.method(globalThis,'fetch',async (input,options={}) => {
    const url = new URL(input);
    assert.equal(url.origin,settings.SUPABASE_URL);
    const auth = options.headers?.Authorization;
    if (url.pathname === '/rest/v1/profiles') return Response.json([profile]);
    if (url.pathname === '/rest/v1/rpc/portal_session_idle') return Response.json(300000);
    if (url.pathname === '/rest/v1/rpc/consume_admin_auth_rate_limit') {
      return Response.json([{ allowed:true, remaining:7, retry_after:0 }]);
    }
    if (url.pathname === '/auth/v1/user' && options.method === 'PUT') {
      assert.equal(auth,`Bearer ${verifiedSession}`);
      passwordChanges++;
      return Response.json({ id:subject });
    }
    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id:subject, factors });
    }
    if (url.pathname === '/auth/v1/factors') {
      assert.equal(auth,`Bearer ${passwordSession}`);
      assert.equal(JSON.parse(options.body).factor_type,'totp');
      enrollments++;
      return Response.json({ id:fixtureFactor.id,totp:{ qr_code:mockQr,secret:mockSecret } });
    }
    if (url.pathname === `/auth/v1/factors/${fixtureFactor.id}/challenge`) {
      assert.equal(auth,`Bearer ${passwordSession}`);
      return Response.json({ id:challengeId });
    }
    if (url.pathname === `/auth/v1/factors/${fixtureFactor.id}/verify`) {
      assert.equal(auth,`Bearer ${passwordSession}`);
      const body = JSON.parse(options.body);
      assert.equal(body.challenge_id,challengeId);
      if (body.code !== '012345') return Response.json({ error_code:'mfa_verification_failed' },{ status:400 });
      if (issuerToken === verifiedSession) factors = [fixtureFactor];
      return Response.json({ access_token:issuerToken,refresh_token:'new-fixture-refresh',expires_in:3600 });
    }
    if (url.pathname === '/auth/v1/logout') return new Response(null,{ status:204 });
    if (url.pathname === '/rest/v1/company_settings') {
      assert.equal(auth,`Bearer ${verifiedSession}`);
      protectedReads++;
      return Response.json([{ company_name:'Fixture Business' }]);
    }
    throw new Error('Unexpected request');
  });

  async function call(action, token, body) {
    const response = { headers:{}, setHeader(key,value) { this.headers[key]=value; }, end(value) { this.body=JSON.parse(value); } };
    await adminAuth({
      method:body ? 'POST' : 'GET', url:`/api/admin-auth?action=${action}`,
      headers:{ host:'localhost',origin:'http://localhost',cookie:token ? `ns_admin_access=${token}` : '' },
      body
    },response);
    return response;
  }

  assert.equal((await call('mfa-enroll','',{})).statusCode,401);
  assert.deepEqual((await call('session',passwordSession)).body,{ profile,mfaRequired:true,factors:[],idleRemainingMs:300000 });
  for (const action of ['dashboard','invoices','settings']) {
    const denied = await call(action,passwordSession);
    assert.equal(denied.statusCode,403);
    assert.equal(denied.body.code,'mfa_required');
  }
  assert.equal((await call('quotation-send',passwordSession,{})).statusCode,403);
  assert.equal((await call('settings',verifiedSession)).statusCode,403);
  assert.equal(protectedReads,0);

  const enrollment = await call('mfa-enroll',passwordSession,{});
  assert.equal(enrollment.statusCode,200);
  assert.equal(enrollment.headers['Cache-Control'],'no-store, max-age=0');
  assert.deepEqual(enrollment.body,{
    factorId:fixtureFactor.id,qrImage:`data:image/svg+xml;base64,${Buffer.from(mockQr).toString('base64')}`,secret:mockSecret
  });
  const verify = code => call('mfa-verify',passwordSession,{ factorId:fixtureFactor.id,code });
  assert.equal((await verify('111111')).statusCode,400);
  issuerToken = passwordSession;
  assert.equal((await verify('012345')).statusCode,500);
  issuerToken = verifiedSession;
  const success = await verify('012345');
  assert.equal(success.statusCode,200);
  assert.equal(success.body.mfaRequired,false);
  assert.match(success.headers['Set-Cookie'][0],/HttpOnly/);
  assert.match(success.headers['Set-Cookie'][1],/new-fixture-refresh/);
  assert.equal((await call('settings',wrongSubject)).statusCode,401);
  assert.equal((await call('settings',verifiedSession)).statusCode,200);
  assert.equal(protectedReads,1);

  const existing = await call('session',passwordSession);
  assert.deepEqual(existing.body.factors,[{ id:fixtureFactor.id,name:'Test authenticator' }]);
  assert.equal((await call('mfa-enroll',passwordSession,{})).statusCode,409);
  assert.equal(enrollments,1);

  const password = 'fixture-long-password';
  const recovery = await call('update-password','',{ accessToken:passwordSession,password });
  assert.equal(recovery.statusCode,403);
  assert.equal(recovery.body.code,'recovery_mfa_required');
  assert.equal(passwordChanges,0);
  assert.equal((await call('update-password','',{ accessToken:passwordSession,password,
    factorId:fixtureFactor.id,code:'012345' })).statusCode,200);
  assert.equal(passwordChanges,1);
});
