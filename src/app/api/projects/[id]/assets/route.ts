import { NextResponse } from "next/server";

// Recordings used to be uploaded here. GitHub now holds every source file, so older copies of
// publish.mjs that still call this get a clear message instead of a bare 404.
const gone = () =>
  NextResponse.json(
    {
      error:
        "Promo Studio no longer stores recordings; they're committed to Git now. Copy the latest publish.mjs from the promo-film skill template into this folder and run it again.",
    },
    { status: 410 },
  );

export const GET = gone;
export const PUT = gone;
