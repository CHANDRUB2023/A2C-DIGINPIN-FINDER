import { NextRequest, NextResponse } from 'next/server';
import {
  SESSION_COOKIE_NAME,
  createSessionCookieValue,
  verifyAutomationToken,
  verifySessionCookieValue,
} from '@/lib/spreadsheet/session-auth';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const secret = process.env.DIGIPIN_AUTOMATION_TOKEN?.trim();
  const cookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const authenticated = verifySessionCookieValue(cookie, secret);

  return NextResponse.json(
    {
      authenticated,
      exportAllowed: process.env.DIGIPIN_AUTOMATION_EXPORT_ALLOWED?.trim() === 'true',
      googleConfigured: Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim()),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(request: NextRequest) {
  const secret = process.env.DIGIPIN_AUTOMATION_TOKEN?.trim();
  if (!secret || secret.length < 32) {
    return NextResponse.json(
      { error: 'Server automation token is not configured.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  let body: { token?: unknown };
  try {
    body = (await request.json()) as { token?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  if (typeof body.token !== 'string' || !verifyAutomationToken(body.token, secret)) {
    return NextResponse.json(
      { error: 'Invalid automation token.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const response = NextResponse.json(
    {
      authenticated: true,
      exportAllowed: process.env.DIGIPIN_AUTOMATION_EXPORT_ALLOWED === 'true',
      googleConfigured: Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim()),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );

  response.cookies.set(SESSION_COOKIE_NAME, createSessionCookieValue(secret), {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 86400,
  });

  return response;
}

export async function DELETE() {
  const response = NextResponse.json(
    { authenticated: false },
    { headers: { 'Cache-Control': 'no-store' } }
  );
  response.cookies.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  });
  return response;
}
