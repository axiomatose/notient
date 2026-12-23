/**
 * Component: The services a board can be linked to
 * Documentation: documentation/backend/services/forgejo.md
 *
 * `available: false` is one we mean to add: Settings lists it as coming later. To add one: a client that answers as
 * lib/forgejo.js does (lib/github.js shows how), then `available: true`. `home`: its address when none is given.
 */
import { createForgejoClient } from "./forgejo.js";
import { createGithubClient } from "./github.js";

export const PROVIDERS = [
  { id: "forgejo", name: "Forgejo", available: true, client: createForgejoClient },
  { id: "github", name: "GitHub", available: true, client: createGithubClient, home: "https://github.com" },
  { id: "gitea", name: "Gitea", available: false },
  { id: "gitlab", name: "GitLab", available: false },
  { id: "linear", name: "Linear", available: false },
];

export const providerOf = (id) => PROVIDERS.find((p) => p.id === id && p.available);
