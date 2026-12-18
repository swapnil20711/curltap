"use server";

export async function runAction() {
  await fetch("http://localhost:3456/api/upstream?from=action");
}
