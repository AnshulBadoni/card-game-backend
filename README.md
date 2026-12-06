
## Seasons and Villain Campaigns

The `/api/seasons` module stores timed seasons, encounter progression and player season progress. Admins can manage seasons through `/api/seasons/admin/manage`, create villain opponents through the existing `/api/admin/bots` endpoint (with `kind: "villain"`, `bannerUrl` and `bio` metadata), and attach those bots to minion, elite and final-boss encounters.

A season uses `startAt` and `endAt` timestamps. The effective state is calculated from the current time, so scheduled seasons become active and expired seasons become completed without relying on a running cron process. Published seasons cannot overlap; active season configuration is locked. Each final boss must have at least one unlock condition. Supported conditions are season win count, defeating a named encounter, and defeating every encounter in a group.

Battle start accepts optional `seasonId` and `seasonEncounterId`. The backend validates the season window, encounter-to-bot association and unlock conditions before creating a battle. A player victory records season points and encounter progress once per battle, then grants configured first-win or repeat-win rewards. Milestone claims are guarded against duplicate claims. The existing non-season battle flow remains unchanged.

### Season progress tracking updates

- Season progress stores earned gold and encounter win counts.
- Milestones support points, gold earned during the season, season wins and encounters defeated.
- Existing positive economy transactions within the season date range are used to populate the gold-earned progress counter for existing players.
- Encounter completion can require multiple wins; dependent encounter unlocks evaluate the configured required win count.


### Season launch inbox and encounter scenes

- `POST /api/seasons/admin/manage` accepts `launchGift` rewards. Scheduled seasons are activated by the server lifecycle worker when their start time arrives.
- Each player receives one unique `season_launch` inbox notification per season. Players can list `/api/inbox`, mark items read, and claim launch gifts at `/api/inbox/:id/claim`.
- Season encounter configuration accepts `victoryDialogue` (one beat per line) and `specialDialogues` matched by selected fetish and bot personality. On the first clear, the battle response includes `seasonVictoryScene`.
- Personality CRUD now supports `PATCH /api/admin/personalities/:id`.
- Season update is available for non-archived seasons, including active seasons. DELETE archives the season, preserving player progress and reward history.

## Onboarding, avatars, and packs

- Registration grants exactly three distinct random active Common cards. Registration is rejected with a clear configuration error if fewer than three active Common cards exist; duplicates are never used. Existing accounts with an empty inventory receive the same one-time starter grant on login or `/api/auth/me`.
- Player profiles store onboarding completion, selected avatar, dialogue preference, and three relationship slots. Onboarding requires three distinct cards from the player's inventory. The client loads the authoritative inventory list for its selectors, and the API independently validates ownership. Relationship labels are free text (up to 40 characters); suggestion chips are optional.
- When a player sells the last copy of a card selected as a story connection, that slot is cleared automatically.
- Admin endpoints under `/api/admin/avatars` manage avatar catalogue entries; `/api/admin/packs` manages card packs and optional card pools.
- The server creates default Common, Rare, Epic, and Legendary pack entries when absent. Admins can edit their prices and artwork.
- Pack distribution: Common = 3 Common + 1 Common; Rare = 3 Common + 1 Rare; Epic = 3 Rare + 1 Epic; Legendary = 3 Epic + 1 Legendary. Pack opening draws without replacement, including the guaranteed card; the backend rejects insufficient pools without consuming the pack.
- Purchased avatars remain owned if hidden from the Market. Purchased packs remain openable if hidden from the Market.
- Story text supports `relation_1`, `relation_2`, and `relation_3`; the story and season battle APIs resolve them to the player's configured character names.


## Season story moments

Season encounters accept `storyScenes.firstEncounter`, `storyScenes.firstLoss`, and `storyScenes.firstVictory`. Each scene supports `dialogue`, `backgroundUrl`, `portraitUrl`, `musicUrl`, and `soundUrl`. Per-user scene flags are stored in `UserSeasonProgress.storyFlags` to prevent repeated playback on rematches. Relationship placeholders support `relation_1`–`relation_3` and `relation_1_role`–`relation_3_role`.

### Battle dialogue selection

- Admin-authored `End Story (Loss)` templates are selected by trigger and matching personality, attribute, and fetish filters. Fetish-specific templates take priority, followed by personality-specific and attribute-specific matches. Filter values are compared case-insensitively.
- If no `End Story (Loss)` template matches, the backend emits a neutral system message rather than hardcoded character dialogue.

## Backblaze B2 media storage

Admin media uploads are sent from the browser to `POST /api/admin/media/upload`. The browser sends file bytes to the authenticated backend; Backblaze credentials remain exclusively on the backend. MongoDB stores the media URL with the associated card/avatar/pack/bot/season/story record when the admin saves it. The B2 bucket stays private; game playback is delivered through signed backend media-proxy URLs.

Configure these variables in the backend `.env`:

```env
B2_APPLICATION_KEY_ID=your_application_key_id
B2_APPLICATION_KEY=your_application_key
B2_BUCKET_ID=your_bucket_id
B2_BUCKET_NAME=your_bucket_name
# Keep empty for private bucket proxy delivery.
B2_PUBLIC_BASE_URL=
```

Create a Backblaze application key scoped to the target bucket with both `writeFiles` (uploads) and `readFiles` (private media playback). Keep the bucket set to **Private** and `B2_PUBLIC_BASE_URL` empty. Do not put B2 credentials in frontend `.env` variables. The admin-only upload endpoint accepts supported image/audio/video MIME types up to 100 MB.