import { Avatar, Style, type StyleDefinition } from "@dicebear/core";
import voxelBotDefinition from "@dicebear/styles/voxel-bot.json";
import { ImageResponse } from "next/og";

const style = new Style(voxelBotDefinition as unknown as StyleDefinition);

export function GET(request: Request): Response {
  const seed = new URL(request.url).searchParams.get("seed");
  if (!seed || seed.length > 256) return new Response("Invalid avatar seed", { status: 400 });

  const svg = new Avatar(style, { seed, tags: ["!animation"] }).toString();
  const image = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  return new ImageResponse(
    // eslint-disable-next-line @next/next/no-img-element
    <img src={image} width={80} height={80} alt="" />,
    { width: 80, height: 80, headers: { "Cache-Control": "public, max-age=86400" } },
  );
}
