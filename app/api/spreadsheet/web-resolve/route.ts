import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, verifySessionCookieValue } from '@/lib/spreadsheet/session-auth';
import { POST as resolvePost } from '../resolve/route';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const secret = process.env.DIGIPIN_AUTOMATION_TOKEN?.trim();
  const cookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  if (!verifySessionCookieValue(cookie, secret)) {
    return NextResponse.json(
      { error: 'Operator authorization required before running paid API processing.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const rawBody = await request.text();
  const internalHeaders = new Headers(request.headers);
  internalHeaders.set('authorization', `Bearer ${secret}`);
  internalHeaders.set('content-type', 'application/json');

  const internalReq = new NextRequest(request.url, {
    method: 'POST',
    headers: internalHeaders,
    body: rawBody,
  });

  return resolvePost(internalReq);
}
