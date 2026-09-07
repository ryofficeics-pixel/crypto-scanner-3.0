import { NextResponse } from "next/server";
import { getNewListingAnnouncementsWithHealth } from "@/lib/announcements";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { announcements, health } = await getNewListingAnnouncementsWithHealth();
  return NextResponse.json({
    fetchedAt: new Date().toISOString(),
    announcements,
    sourceHealth: health,
  });
}
