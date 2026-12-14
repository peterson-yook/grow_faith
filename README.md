# 성경·기도 기록 (Bible and prayer tracker)

A small web app for a group to log Bible chapters read and minutes prayed, cheer each other, and see team rankings for the month. People log in by typing their name.

- `index.html`: the whole app (Korean and English).
- `api/db.js`: a Vercel function that stores everything in one Redis hash (Upstash REST variables, or a `REDIS_URL`).

## Deploy on Vercel (free Hobby plan)

1. In Vercel, choose Add New > Project and import this GitHub repository. Keep the default settings and deploy.
2. In the project, open Storage, add a Redis database on a free plan (Upstash for Redis, or Redis) and connect it to this project. Any of these work: `KV_REST_API_URL` + `KV_REST_API_TOKEN`, `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (with or without a prefix), or `REDIS_URL`.
3. Redeploy so the function picks up those variables. `/api/db` answers `not_configured` until it finds them.
4. Open the site and log in first with your own name. The first person to log in becomes the main admin.

Anyone with the link can use the site, so share it only with your group.

Live site: Vercel project grow_faith_vercel, deployed from this repo (main).
