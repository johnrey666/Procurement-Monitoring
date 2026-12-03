import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Procurement Inventory Management",
    short_name: "Procurement",
    description: "A calmer way to manage inventory and expiry dates.",
    start_url: "/",
    display: "standalone",
    background_color: "#f7f8f5",
    theme_color: "#245c45",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
