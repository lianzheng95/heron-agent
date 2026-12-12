import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import PetApp from "./PetApp";
import PetGallery from "./PetGallery";
import "./styles.css";

const mode =
  typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("mode") : null;
const isPetMode = mode === "pet";
const isPetGalleryMode = mode === "pet-gallery";

// Transparent, click-through desktop window for the pet; an opaque review page for the gallery.
if (isPetMode) document.documentElement.dataset.mode = "pet";
else if (isPetGalleryMode) document.documentElement.dataset.mode = "pet-gallery";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isPetMode ? <PetApp /> : isPetGalleryMode ? <PetGallery /> : <App />}
  </StrictMode>,
);
