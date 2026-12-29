const NANP_HIGH_RISK_AREA_CODES = new Set([
  "900",
  "976",
  "809",
  "829",
  "849",
  "876",
  "658",
  "242",
  "246",
  "264",
  "268",
  "284",
  "345",
  "441",
  "473",
  "649",
  "664",
  "721",
  "758",
  "767",
  "784",
  "868",
  "869"
]);

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function encodeBase64Url(input: string | Uint8Array): string {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  return encodeBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  if (aBytes.length !== bBytes.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

export async function computeTwilioSignature(
  authToken: string,
  targetUrl: string,
  formParams?: Record<string, string>
): Promise<string> {
  let payload = targetUrl;
  if (formParams) {
    const sortedKeys = Object.keys(formParams).sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    for (const key of sortedKeys) {
      payload += `${key}${formParams[key] ?? ""}`;
    }
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(authToken),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payload)
  );
  return encodeBase64(new Uint8Array(signature));
}

export async function validateTwilioSignature(
  authToken: string,
  signatureHeader: string | null,
  targetUrl: string,
  formParams?: Record<string, string>
): Promise<boolean> {
  if (!authToken || !signatureHeader) {
    return false;
  }
  const expected = await computeTwilioSignature(
    authToken,
    targetUrl,
    formParams
  );
  return constantTimeStringEqual(expected, signatureHeader.trim());
}

export async function hashCallerId(
  callerId: string,
  secretKey: string
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secretKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(callerId.trim())
  );
  const bytes = new Uint8Array(digest);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function isAllowedNorthAmericanNumber(rawPhone: string): boolean {
  const normalized = rawPhone.trim();
  const match = /^\+1([2-9]\d{2})([2-9]\d{6})$/.exec(normalized);
  if (!match) {
    return false;
  }
  const areaCode = match[1];
  if (!areaCode || NANP_HIGH_RISK_AREA_CODES.has(areaCode)) {
    return false;
  }
  return true;
}

/**
 * Twilio reports an error on the browser's device when the token runs out, even
 * mid-call, so it outlasts the notice, a full conversation and the debrief.
 */
export const BROWSER_CALL_TOKEN_TTL_SECONDS = 10 * 60;

export async function mintTwilioVoiceAccessToken(params: {
  accountSid: string;
  apiKeySid: string;
  apiKeySecret: string;
  twimlAppSid: string;
  identity: string;
  ttlSeconds?: number;
  nowSeconds?: number;
}): Promise<string> {
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttl = params.ttlSeconds ?? BROWSER_CALL_TOKEN_TTL_SECONDS;

  const header = {
    typ: "JWT",
    alg: "HS256",
    cty: "twilio-fpa;v=1"
  };

  const payload = {
    jti: `${params.apiKeySid}-${now}`,
    iss: params.apiKeySid,
    sub: params.accountSid,
    iat: now,
    exp: now + ttl,
    grants: {
      identity: params.identity,
      voice: {
        incoming: { allow: false },
        outgoing: { application_sid: params.twimlAppSid }
      }
    }
  };

  const signingInput = `${encodeBase64Url(JSON.stringify(header))}.${encodeBase64Url(
    JSON.stringify(payload)
  )}`;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(params.apiKeySecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${encodeBase64Url(new Uint8Array(sig))}`;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
