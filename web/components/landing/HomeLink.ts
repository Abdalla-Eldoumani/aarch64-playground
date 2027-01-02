"use client";

// The 404 page is part of every page, and Next loads for its links what the last
// page at the root loads for its own. Under this name the home page's are not
// taken for the same ones, so the playground does not load the home page.
export { default as HomeLink } from "next/link";
