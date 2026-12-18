export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerCurltap } = await import("curltap/server");
    registerCurltap();
  }
}
