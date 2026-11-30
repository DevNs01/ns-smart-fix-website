export const fixtureFactor = {
  id:'20000000-0000-4000-8000-000000000001',
  factor_type:'totp', status:'verified', friendly_name:'Test authenticator'
};
export const fixtureSessionId = '40000000-0000-4000-8000-000000000001';

// The fake Auth server validates these fixture tokens during requests.
export function fixtureToken(subject, aal = 'aal2', sessionId = fixtureSessionId) {
  const claims = Buffer.from(JSON.stringify({ sub:subject, aal, session_id:sessionId })).toString('base64url');
  return `eyJhbGciOiJIUzI1NiJ9.${claims}.fixture-signature`;
}
