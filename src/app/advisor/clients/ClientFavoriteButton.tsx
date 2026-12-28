"use client";

// AI Hunter · 客户关注按钮 (2026-12-28 品聘借鉴)
// 点击 POST /api/advisor/clients/[id]/favorite, 成功后 router.refresh() 同步服务端数据。

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

export function ClientFavoriteButton({
  clientId,
  favorite: initialFavorite,
  size = "sm",
}: {
  clientId: string;
  favorite: boolean;
  size?: "sm" | "md";
}) {
  const router = useRouter();
  const [fav, setFav] = useState(Boolean(initialFavorite));
  const [busy, setBusy] = useState(false);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/advisor/clients/${encodeURIComponent(clientId)}/favorite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ favorite: !fav }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) throw new Error(j.message || `操作失败 (HTTP ${r.status})`);
      setFav(Boolean(j.favorite));
      router.refresh();
    } catch (e: any) {
      alert(e?.message || "操作失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      variant={fav ? "primary" : "default"}
      size={size}
      disabled={busy}
      aria-pressed={fav}
      onClick={toggle}
    >
      {fav ? "已关注" : "关注"}
    </Button>
  );
}

export default ClientFavoriteButton;
