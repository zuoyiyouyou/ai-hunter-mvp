import { redirect } from "next/navigation";
export const dynamic = "force-dynamic";
export default function SettingsLlmRedirect() {
  redirect("/admin/llm-settings");
}
