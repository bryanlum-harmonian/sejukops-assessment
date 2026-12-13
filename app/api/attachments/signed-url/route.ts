import { NextResponse, type NextRequest } from "next/server";
import { getCurrentProfile } from "@/lib/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { selectOne } from "@/lib/supabase/typed-select";

// Long enough to watch a short video; every Preview click asks for a fresh link.
const SIGNED_URL_SECONDS = 300;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Short-lived signed URL after RLS-authorized metadata lookup. */
export async function GET(request: NextRequest) {
  const profile = await getCurrentProfile();
  if (!profile) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  }

  const attachmentId = request.nextUrl.searchParams.get("attachmentId");
  if (!attachmentId || !/^[0-9a-f-]{36}$/i.test(attachmentId)) {
    return NextResponse.json({ error: "Invalid attachment." }, { status: 422 });
  }

  const supabase = await createSupabaseServerClient();
  const attachment = await selectOne<{
    object_path: string;
    file_name: string;
    mime_type: string;
  }>(
    supabase
      .from("job_attachments")
      .select("object_path, file_name, mime_type")
      .eq("id", attachmentId)
      .maybeSingle()
  ).catch(() => null);

  if (!attachment) {
    return NextResponse.json({ error: "Attachment not found." }, { status: 404 });
  }

  const { data: signed, error: signError } = await supabase.storage
    .from("job-evidence")
    .createSignedUrl(attachment.object_path, SIGNED_URL_SECONDS);

  if (signError || !signed) {
    return NextResponse.json({ error: "Preview is unavailable." }, { status: 503 });
  }

  return NextResponse.json(
    {
      url: signed.signedUrl,
      fileName: attachment.file_name,
      mimeType: attachment.mime_type,
      expiresInSeconds: SIGNED_URL_SECONDS,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}