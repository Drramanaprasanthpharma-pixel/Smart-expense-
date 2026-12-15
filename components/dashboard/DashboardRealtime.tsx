"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export default function DashboardRealtime({ businessId }: { businessId: string }) {
  const router = useRouter();

  useEffect(() => {
    const supabase = createClient();
    const channel = supabase.channel(`dashboard:${businessId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "expenses", filter: `business_id=eq.${businessId}` }, () => router.refresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "transactions", filter: `business_id=eq.${businessId}` }, () => router.refresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "expense_intake", filter: `business_id=eq.${businessId}` }, () => router.refresh())
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [businessId, router]);

  return null;
}
