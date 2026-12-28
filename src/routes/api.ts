import { Elysia, t } from "elysia";
import type { Env } from "../lib/env";
import { createRestAPIClient, MastoHttpError } from "masto";

const campaignRegex = /その場で当たるチャンス|本投稿をリポスト|引用RP|キャンペーンルール/;

const MAX_STATUS_LENGTH = 500;

// 絵文字などのサロゲートペアを壊さないよう、コードポイント単位で数える
const truncate = (text: string, max: number): string => {
  const chars = Array.from(text);
  if (chars.length <= max) {
    return text;
  }

  return (
    chars
      .slice(0, Math.max(max - 1, 0))
      .join("")
      // 途中で切れた URL はリンクとして壊れるうえ、Mastodon 側で 23 文字として数えられるため落とす
      .replace(/https?:\/\/\S*$/, "")
      .trimEnd() + "…"
  );
};

const TWITTER_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

// x.com のリンクは Mastodon 側で embed が出ないため、fxtwitter.com に差し替える
const toFxTwitterUrl = (link: string): string => {
  try {
    const url = new URL(link);
    if (!TWITTER_HOSTS.has(url.hostname)) {
      return link;
    }

    url.hostname = "fxtwitter.com";
    return url.toString();
  } catch {
    return link;
  }
};

export const apiRoute = new Elysia({ aot: false }).guard(
  {
    beforeHandle({ store, set, query }) {
      const env = (store as Record<string, unknown>)["env"] as Env;
      if (env.SIGNATURE_TOKEN === query.token) {
        return;
      }

      return (set.status = "Unauthorized");
    },
    query: t.Object({
      token: t.String(),
    }),
  },
  (app) =>
    app.post(
      "/post",
      async ({ body, store }) => {
        console.log(body);
        const env = (store as Record<string, unknown>)["env"] as Env;

        const accounts = Object.fromEntries(
          env.TOKEN_LIST.split(",")
            .map((token) => token.trim().split(":"))
            .filter(
              (e): e is [string, string] => !!(e.length === 2 && e[0] && e[1]),
            ),
        );

        const token = accounts[body.UserName];
        if (!token) {
          console.log("User not found", body.UserName);
          return { success: false, reason: "User not found" };
        }

        const masto = createRestAPIClient({
          url: env.MASTODON_ENDPOINT,
          accessToken: token,
        });

        const text = body.Text.replaceAll("@", "@.");
        if (campaignRegex.test(text)) {
          console.log("Campaign post was skipped", text, body.LinkToTweet);
          return { success: false, reason: "Campaign post was skipped" };
        }

        const suffix = `\n\n${toFxTwitterUrl(body.LinkToTweet)}`;

        const status = `${truncate(text, MAX_STATUS_LENGTH - Array.from(suffix).length)}${suffix}`;

        try {
          await masto.v1.statuses.create({
            status,
            visibility: "unlisted",
          });
        } catch (error) {
          // 500 の原因を追えるよう、Mastodon からの応答と投稿しようとした本文を残す
          if (error instanceof MastoHttpError) {
            console.error("Mastodon API error", {
              statusCode: error.statusCode,
              message: error.message,
              description: error.description,
              details: error.details,
              status,
            });
          } else {
            console.error("Failed to post status", error, status);
          }
          throw error;
        }

        return { success: true };
      },
      {
        body: t.Object({
          Text: t.String(),
          UserName: t.String(),
          LinkToTweet: t.String(),
        }),
      },
    ),
);
