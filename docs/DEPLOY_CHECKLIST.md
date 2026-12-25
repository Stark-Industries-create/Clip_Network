# Deploy checklist

A short routine for every release to the live app. It takes about five minutes and catches the problems that
tests on a laptop cannot: a missing migration, a worker that did not come back, or a page that breaks only with
real data.

## Before the deploy

1. Open **Admin, System health**. Write down three numbers so you can compare after: workers online, waiting work,
   and the slowest-5% time of the top three routes under **Speed**.
2. If the release touches posting, publishing, accounts or the worker, press **Pause all posting** on the same page
   and give a reason ("Deploying"). Posts are held, not failed: anything due waits and goes out when you resume.
   Posts already uploaded to YouTube or Facebook with a set time are published by the platform itself; the panel
   says how many there are.
3. Check that nobody is in the middle of a large upload you know about. The worker finishes its current job before
   it restarts (up to 10 minutes), so a long analysis delays the deploy rather than breaking it.

## The deploy

```sh
cd /opt/clip-network && git pull --ff-only && ./deploy/deploy.sh --no-pull
```

The script backs up the database, builds new images while the old ones keep serving, applies migrations,
then starts the new version beside the old one and sends visitors to it once it answers. If the new version does not
start, visitors never see it. Pages can be slower during the build, which uses the same processor. If it stops with an error, the
old version is still running; read the last lines it printed before trying again.

## Right after (signed in as staff)

Work through these in order. Each is one page and one thing to look for.

| Page | Check |
| --- | --- |
| Home | Loads without an error banner. The "waiting" count matches the number on the review queue. |
| Clips | The list loads, best score first. Opening one clip plays its video. |
| Review queue | Loads. At most one warning banner. |
| Editor | Open a clip's editor. The page appears at once; the full recording loads within about a minute. |
| New clip | The paste box is there. Do not start a real job unless you mean to. |
| Admin, System health | The status line says "Everything is running", or names only things you expected. Workers online is back to the number from before. |
| Admin, System health, Speed | No route shows server errors that were not there before. Slowest-5% times are in the same range as before. |
| Admin, Samples | Loads and lists the samples shown on Home. |

Then:

1. If you paused posting, press **Resume posting**. If posts are waiting, it asks before they go out.
2. Watch **Waiting work** for five minutes. Scheduled posts should fall back to zero, and no new failures should
   appear in the last-day counts.

## If something is wrong

- A page is broken but posting and the worker are fine: go back with `./deploy/rollback.sh` and leave posting on.
- Posts are failing or going out wrong: press **Pause all posting** first, then go back. Resume once the cause is
  understood.
- Going back restores the previous images, not the database. A migration that already ran stays, so check that
  the release's migrations only add tables or columns before relying on a rollback.
