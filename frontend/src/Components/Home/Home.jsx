import React from "react";
import { Helmet } from "react-helmet-async"; // ✅ Correct import
import { Hero } from "../Hero";
import Slider from "../Slider";
import { Features } from "../Features";
import { Newletter } from "../Newletter";

export const Home = () => {
  return (
    <>
      <Helmet>
        <title>ARTS OF IMAGINATION EVER | Curated Digital Art &amp; Gallery</title>
        <meta
          name="description"
          content="Discover curated digital art, high-resolution AI and fantasy illustrations, and exclusive premium artworks at ARTS OF IMAGINATION EVER."
        />
        <link rel="canonical" href="https://aoieworld.com/" />
        <meta property="og:site_name" content="ARTS OF IMAGINATION EVER" />
        <meta property="og:title" content="ARTS OF IMAGINATION EVER | Curated Digital Art & Gallery" />
        <meta
          property="og:description"
          content="Discover curated digital art, high-resolution AI and fantasy illustrations, and exclusive premium artworks at ARTS OF IMAGINATION EVER."
        />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="https://aoieworld.com/" />
        <meta property="og:image" content="https://aoieworld.com/imgs/background.jpg" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content="ARTS OF IMAGINATION EVER | Curated Digital Art & Gallery" />
        <meta
          name="twitter:description"
          content="Discover curated digital art, high-resolution AI and fantasy illustrations, and exclusive premium artworks at ARTS OF IMAGINATION EVER."
        />
        <meta name="twitter:image" content="https://aoieworld.com/imgs/background.jpg" />
      </Helmet>

      <section>
        <Hero />
        <Slider />
        <Features />
        <Newletter />
      </section>
    </>
  );
};