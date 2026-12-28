import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SITE_ORIGIN = "https://women.an51.su";
const STATE_COOKIE = "__Host-women-oauth-state";

type GitHubTokenResponse = { access_token?: string };

function sameState(received: string | null, expected: string | undefined) {
  if (!received || !expected) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function safeScriptString(value: string) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\\u2028/g, "\\u2028")
    .replace(/\\u2029/g, "\\u2029");
}

function renderAuthScript(kind: "success" | "error", payload: string) {
  const message =
    kind === "success"
      ? `authorization:github:success:${JSON.stringify({ token: payload, provider: "github" })}`
      : `authorization:github:error:${JSON.stringify({ message: payload })}`;
  const messageLiteral = safeScriptString(message);
  const originLiteral = safeScriptString(SITE_ORIGIN);

  return `<!doctype html><html><head><meta charset="utf-8"><title>GitHub authorization</title></head><body><script>(()=>{const target=${originLiteral};const response=${messageLiteral};const opener=window.opener;if(!opener||opener.closed){document.body.textContent="Authorization window can be closed.";return;}let completed=false;const onMessage=(event)=>{if(completed||event.source!==opener||event.origin!==target||event.data!=="authorizing:github")return;completed=true;window.removeEventListener("message",onMessage,false);opener.postMessage(response,target);};window.addEventListener("message",onMessage,false);opener.postMessage("authorizing:github",target);})();</script></body></html>`;
}

function callbackResponse(kind: "success" | "error", payload: string, status = 200) {
  const response = new NextResponse(renderAuthScript(kind, payload), {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'self'",
    },
  });
  response.cookies.set(STATE_COOKIE, "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}

export async function GET(req: NextRequest) {
  const expectedState = req.cookies.get(STATE_COOKIE)?.value;
  const receivedState = req.nextUrl.searchParams.get("state");
  if (!sameState(receivedState, expectedState)) {
    return callbackResponse("error", "Authorization state check failed.", 400);
  }

  if (req.nextUrl.searchParams.has("error")) {
    return callbackResponse("error", "GitHub authorization was not completed.", 400);
  }

  const code = req.nextUrl.searchParams.get("code");
  const clientId = process.env.GITHUB_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GITHUB_OAUTH_CLIENT_SECRET;
  if (!code || !clientId || !clientSecret) {
    return callbackResponse("error", "GitHub authorization is unavailable.", 503);
  }

  try {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!tokenRes.ok) {
      return callbackResponse("error", "GitHub token exchange failed.", 502);
    }
    const data = (await tokenRes.json()) as GitHubTokenResponse;
    if (!data.access_token) {
      return callbackResponse("error", "GitHub token exchange failed.", 502);
    }
    return callbackResponse("success", data.access_token);
  } catch {
    return callbackResponse("error", "GitHub token exchange failed.", 502);
  }
}
