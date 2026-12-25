"use server";

export async function runAction() {
  const res = await fetch("http://localhost:3456/api/upstream?from=action");
  return res.json();
}
