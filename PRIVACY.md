# Privacy policy for Tube Lounge

Last updated: 2026-12-14

Tube Lounge is a self-hosted web app. It runs on the server its owner installs
it on (for example, an umbrelOS device). There is no central Tube Lounge
service, and the developer of this project does not receive your data.

## What data is handled

- **Search and browsing.** When you search, or open Home or Trending, the
  server sends your search text or the request to the YouTube Data API v3
  using the API key set by the server owner. Results are not stored.
- **Google sign-in (optional).** If you sign in with Google, the app asks for
  read-only access to your YouTube data (`youtube.readonly`). It uses this to
  list your subscriptions, playlists and liked videos. The app does not write
  to your YouTube account.
- **Stored on the server.** Signed-in sessions are saved to a file on the
  server (set by `GOOGLE_SESSIONS_FILE`). The file holds the Google refresh
  token and access token for each session, and is readable only by the server
  user. Your browser holds only a session cookie (`tl_session`), which is
  HttpOnly and SameSite=Strict.
- **SponsorBlock.** To skip sponsor segments, the server sends only the first
  4 characters of the SHA-256 hash of a video ID to SponsorBlock
  (sponsor.ajay.app). SponsorBlock does not receive the full video ID from
  this lookup.
- **Video playback.** Videos play in YouTube's embedded player
  (youtube-nocookie.com). YouTube may set cookies and collect data under its
  own privacy policy once the video plays.
- **Images.** Thumbnails and channel images are loaded from YouTube's image
  servers (i.ytimg.com and yt3.ggpht.com), which can see your IP address.

## Google user data

Tube Lounge's use of information received from Google APIs adheres to the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
including the Limited Use requirements.

- It uses Google user data only to provide the subscriptions, playlists and
  liked-videos features that you use.
- It does not transfer Google user data to third parties, except as needed to
  provide those features or to comply with the law.
- It does not use Google user data for advertising, and it does not allow
  humans to read it unless the server owner needs to for security or to
  comply with the law.
- It does not use Google user data to train AI models.

## What is not collected

Tube Lounge has no analytics, advertising or tracking code. The developer does
not collect your data.

## Your choices

- Sign out in the app to delete your session from the server. You can also
  revoke Tube Lounge's access at https://myaccount.google.com/permissions.
- The server owner can delete the sessions file at any time.

## Contact

Questions about this policy: open an issue at
https://github.com/familiarh/tube-lounge/issues

## Changes

Changes to this policy will be committed to this file, and the date above
will be updated.
