import type { MetadataRoute } from "next";

/** Served at /manifest.webmanifest. Colours are the light-theme primary and background tokens. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Pixie GMB Studio",
    short_name: "Pixie GMB",
    description: "Reseñas, publicaciones y aprobaciones de Google Business, de Pixie Estudio.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    // El ícono es el átomo de Pixie sobre negro (el mismo favicon de estudiopixie.com.ar).
    background_color: "#08080b",
    theme_color: "#8155ee",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
