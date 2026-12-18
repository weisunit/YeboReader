import type { MetadataRoute } from "next";
import { APP_NAME, BRAND, DESCRIPTION } from "@/lib/brand";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: APP_NAME,
    short_name: BRAND,
    description: DESCRIPTION,
    start_url: "/",
    scope: "/",
    display: "standalone",
    lang: "zh-CN",
    background_color: "#fcfbf7",
    theme_color: "#235449",
    icons: [192, 512].map((n) => ({ src: `/readers-${n}.png`, sizes: `${n}x${n}`, type: "image/png" })),
  };
}
