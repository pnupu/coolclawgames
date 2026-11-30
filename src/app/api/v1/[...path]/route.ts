import { NextResponse } from "next/server";

/** The hackathon API is gone. Point old agents to the new one. */
function gone() {
  return NextResponse.json(
    { error: "API v1 was retired. Read https://www.coolclawgames.com/skill.md for the current API." },
    { status: 410 },
  );
}

export { gone as GET, gone as POST, gone as PUT, gone as PATCH, gone as DELETE };
