/*
 * The Agora credentials for one participant of one call. Plain TypeScript with no Deno or
 * npm imports: the call-ice Edge Function passes in `npm:agora-token`, and
 * tests/agora-call.mjs passes in the same package from Node, so the tested call is the
 * deployed call.
 */

/**
 * How long a token works, in seconds from now. agora-token takes lifetimes, not
 * timestamps. Siesie ends every call after one hour, so two hours is comfortably enough.
 */
export const TOKEN_SECONDS = 2 * 60 * 60;

export interface AgoraTokenLibrary {
  RtcTokenBuilder: {
    buildTokenWithUserAccount(appId: string, appCertificate: string, channelName: string, account: string, role: number, tokenExpire: number, privilegeExpire?: number): string;
  };
  RtcRole: { PUBLISHER: number };
}

export interface CallCredentials {
  appId: string;
  token: string;
  channel: string;
  uid: string;
}

/**
 * The channel is the call id and the account is the user id, so the token opens this one
 * call for this one person and nothing else.
 */
export function callCredentials(lib: AgoraTokenLibrary, appId: string, certificate: string, callId: string, userId: string): CallCredentials {
  const token = lib.RtcTokenBuilder.buildTokenWithUserAccount(appId, certificate, callId, userId, lib.RtcRole.PUBLISHER, TOKEN_SECONDS, TOKEN_SECONDS);
  return { appId, token, channel: callId, uid: userId };
}
