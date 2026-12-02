/** Preserve the configured origin list; only reviewed staging previews may be added. */
export function gatewayOriginsFromEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  const existing = (env.CORS_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const raw = env.STAGING_VERCEL_CORS_ORIGINS;
  if (!raw) return existing;
  if (
    env.RAILWAY_PROJECT_ID !== '075e27d5-8edc-4ddd-8f27-a5eea3ef5d5a' ||
    env.RAILWAY_ENVIRONMENT_ID !== '49c49479-0810-491c-99cb-fc52ca547c04'
  )
    throw new Error(
      'Additional preview origins are restricted to the approved staging environment.',
    );
  if (raw.length > 8000) throw new Error('Preview origin configuration exceeds its bound.');
  const extra = raw.split(',').map((value) => value.trim());
  if (
    !extra.length ||
    extra.length > 15 ||
    extra.some(
      (origin) =>
        !/^https:\/\/elvorance-staging(?:-(?:admin|client|rep))?-[a-z0-9]+-baraa-abdullatifs-projects\.vercel\.app$/.test(
          origin,
        ),
    )
  )
    throw new Error('Only exact reviewed staging preview origins may be added.');
  return [...new Set([...existing, ...extra])];
}
