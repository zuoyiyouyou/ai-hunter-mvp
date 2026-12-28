import { redirect } from "next/navigation";
export const dynamic = "force-dynamic";
export default async function SearchRedirect(props: { searchParams?: Promise<{ q?: string }> }) {
  const sp = await props.searchParams;
  const q = typeof sp?.q === "string" ? sp.q.trim() : "";
  redirect(q ? `/advisor/candidates?q=${encodeURIComponent(q)}` : "/advisor/candidates");
}
