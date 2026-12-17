// Redirect the esm.sh supabase import to the in-memory fake.
export async function resolve(spec, ctx, next) {
  if (spec.startsWith("https://esm.sh/@supabase/supabase-js")) {
    return { url: new URL("./fake-supabase.mjs", import.meta.url).href, shortCircuit: true };
  }
  return next(spec, ctx);
}
