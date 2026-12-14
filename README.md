# 성경·기도 기록 (Bible and prayer tracker)

A small web app for a group to log Bible chapters read and minutes prayed, cheer each other, and see team rankings for the month. People log in by typing their name.

- `index.html`: the whole app (Korean and English).
- `api/db.js`: a Vercel function that stores everything in one Upstash Redis hash.

## Deploy on Vercel (free Hobby plan)

1. In Vercel, choose Add New > Project and import this GitHub repository. Keep the default settings and deploy.
2. In the project, open Storage, add **Upstash for Redis** (free plan) and connect it to this project. This adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`); either pair works.
3. Redeploy so the function picks up those variables.
4. Open the site and log in first with your own name. The first person to log in becomes the main admin.

Anyone with the link can use the site, so share it only with your group.
