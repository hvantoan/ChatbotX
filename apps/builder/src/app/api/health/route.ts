import { NextResponse } from "next/server"
import { getAppVersion } from "@/lib/app-version"

export function GET() {
  const { version, commit } = getAppVersion()

  return NextResponse.json({
    status: "healthy",
    timestamp: new Date().toISOString(),
    service: "builder",
    version,
    commit,
  })
}
