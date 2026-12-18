import { prisma } from '@/lib/prisma';

// Public read for game cover images (no auth — same trust level as any static
// asset). Every upload creates a NEW GameImage row (ids are never reused), so
// this response is safe to cache aggressively/immutably.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const row = await prisma.gameImage.findUnique({
    where: { id: params.id },
    select: { data: true, mimeType: true },
  });
  if (!row) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(row.data), {
    headers: {
      'content-type': row.mimeType,
      'cache-control': 'public, max-age=31536000, immutable',
    },
  });
}
