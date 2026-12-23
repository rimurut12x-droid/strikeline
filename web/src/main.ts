// Buffer must exist before any Solana module loads: polyfill first, then load the app.
import "./polyfills";
void import("./boot");
