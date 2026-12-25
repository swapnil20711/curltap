const API = "http://localhost:3456/api/upstream";

export async function POST(req: Request) {
  const { email, password } = await req.json();
  // Pretend to check the password with an auth service, then load the profile with the token.
  await fetch(`${API}?from=auth`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const profile = await fetch(`${API}?from=profile`, { headers: { authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.demo" } });
  return Response.json({ signedIn: true, profile: await profile.json() });
}
