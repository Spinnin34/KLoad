/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    user: import('./lib/models').SessionUser | null;
    ssoReady: boolean;
  }
}
