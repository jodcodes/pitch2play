# Pitchfork Newsletter to Spotify Playlist

Automatically creates Spotify playlists from Pitchfork's "10 Best Reviewed Albums of the Week" newsletter emails.

## 🎵 Features

- **Automated Email Processing**: Connects to your email (iCloud IMAP) to fetch Pitchfork newsletters
- **Smart Album Detection**: Parses newsletter content to extract album and artist information
- **Spotify Integration**: Automatically creates and updates Spotify playlists with discovered albums
- **Flexible Search**: Uses multiple search strategies to find albums on Spotify
- **Duplicate Prevention**: Avoids adding the same album multiple times
- **Error Handling**: Comprehensive logging and error recovery

## 🚀 Quick Start

### Prerequisites

- Node.js 16+ 
- Spotify Developer Account
- Email account with IMAP access (tested with iCloud)

### Installation

1. **Clone the repository**
   ```bash
   git clone https://github.com/jodcodes/pitch2play.git
   cd pitch2play
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Install globally (optional)**
   
   To use the `pitch2play` command from anywhere:
   ```bash
   npm install -g ./
   ```
   
   Or if you're in the project directory:
   ```bash
   npm link
   ```

4. **Set up environment variables**
   ```bash
   cp env.example .env
   ```
   
   Edit `.env` with your credentials:
   ```env
   # Email Configuration (iCloud IMAP)
   EMAIL_USER=your-email@icloud.com
   EMAIL_PASS=your-app-specific-password
   TRASH_MAILBOX=Trash
   IMAP_MAILBOX=INBOX

   # Spotify OAuth2
   SPOTIFY_CLIENT_ID=your-spotify-client-id
   SPOTIFY_CLIENT_SECRET=your-spotify-client-secret
   SPOTIFY_REDIRECT_URI=http://localhost:3000/callback
    ```

5. **Set up Spotify OAuth**
   ```bash
   npm run auth
   ```
   
   This will open a browser window for Spotify authorization. After completing the flow, your refresh token will be automatically added to `.env`.

### Usage

After installation, you can use the `pitch2play` command from anywhere in your terminal:

**Create Spotify playlists from Pitchfork emails (default):**
```bash
pitch2play
```

**Set up Spotify OAuth:**
```bash
pitch2play auth
```

**Move emails to trash:**
```bash
pitch2play trash-move --uids 130,131
pitch2play trash-move --uids 130,131 --dry-run  # Preview only
```

**Alternatively, use npm scripts from the project directory:**
```bash
npm start              # Create playlists
npm run auth           # Authenticate with Spotify
npm run trash-move -- --uids 130,131  # Move emails
```

See [PROJECT_STRUCTURE.md](PROJECT_STRUCTURE.md) for architecture details and [docs/RULES.md](docs/RULES.md) for standards.

## 📧 Email Setup

### iCloud Mail Setup

1. Enable 2-Factor Authentication on your Apple ID
2. Generate an App-Specific Password:
   - Go to [appleid.apple.com](https://appleid.apple.com)
   - Sign in → App-Specific Passwords → Generate Password
   - Use this password in `EMAIL_PASS`

### Other Email Providers

The script uses IMAP, so it should work with most email providers. Update the IMAP settings in the code if needed.

## 🎵 Spotify Setup

1. **Create a Spotify App:**
   - Go to [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
   - Create a new app
   - Note your Client ID and Client Secret

2. **Set Redirect URI:**
   - In your Spotify app settings, add `http://localhost:3000/callback`
   - This matches the `SPOTIFY_REDIRECT_URI` in your `.env`

## 🔧 Configuration

### Environment Variables

| Variable | Description | Example |
|----------|-------------|---------|
| `EMAIL_USER` | Your email address | `user@icloud.com` |
| `EMAIL_PASS` | App-specific password | `abcd-efgh-ijkl-mnop` |
| `TRASH_MAILBOX` | Trash folder name | `Trash` |
| `IMAP_MAILBOX` | Inbox folder name | `INBOX` |
| `SPOTIFY_CLIENT_ID` | Spotify app client ID | `1234567890abcdef...` |
| `SPOTIFY_CLIENT_SECRET` | Spotify app secret | `abcdef1234567890...` |
| `SPOTIFY_REDIRECT_URI` | OAuth redirect URI | `http://localhost:3000/callback` |
| `SPOTIFY_REFRESH_TOKEN` | Auto-generated during auth | `AQC...` |
| `SPOTIFY_API_MODE` | Spotify app quota mode: `development` (default) or `extended` | `development` |

Development Mode uses Spotify's 2026 playlist endpoints. For an Extended Quota
Mode app, set `SPOTIFY_API_MODE=extended` to use its existing playlist API.
The setting must match the app; the sync does not retry writes against a second
endpoint when a request fails.

### Playlist Naming

Playlists are automatically named using the format:
```
Pitchfork Best Albums - YYYY-MM-DD
```

## 🛠️ How It Works

1. **Email Fetching**: Connects to your email via IMAP and searches for Pitchfork newsletters
2. **Content Parsing**: Extracts album and artist information from HTML email content
3. **Spotify Search**: Uses multiple search strategies to find albums on Spotify
4. **Playlist Creation**: Creates a new playlist or updates an existing one
5. **Album Addition**: Adds found albums to the playlist, avoiding duplicates

The configured `IMAP_MAILBOX` and INBOX are both checked. Once all ten entries
are parsed, tracks found are verified in the playlist; entries not found after
retries are logged and do not prevent moving the newsletter to Trash. A
newsletter remains in place on an ambiguous match, a technical error, an
incomplete parse, or an unverified playlist update. Matching uses the artist
and album from the newsletter; multiple exact editions are accepted only if
the existing playlist identifies one or they have the same first track.

## 📝 Logging

Messages include UTC timestamps. Info and debug output goes to stdout; warnings
and errors go to stderr. The supplied launchd plist writes those streams to
`logs/launchd.stdout.log` and `logs/launchd.stderr.log` respectively; the
installed agent must use that plist and the directory must exist. `LOG_LEVEL`
accepts `error`, `warn`, `info`, or `debug` (default `info`). An invalid value
produces a warning and falls back to `info`.

The script logs:
- Email connection status
- Albums found and processed
- Spotify search results
- Playlist creation/update status
- Error messages and warnings

The CLI uses `.state/active-run.lock` (or `PITCH2PLAY_STATE_DIR`) to prevent
overlapping sync, authentication and `trash-move` runs. If a process terminates
abruptly, the directory may remain and block the next run. Check the recorded
PID and start time, confirm the original process and its children are no longer
running, and inspect Spotify and the pending mail move before removing the lock.
A PID alone is not proof that the original process is still running.

Before moving a message, the sync and `trash-move` record a pending operation in
`.state/pending-mail-move.json` (or in `PITCH2PLAY_STATE_DIR` when set). If the
process stops or the move fails, later syncs and non-dry-run `trash-move` calls
stop. Stop the scheduled job and confirm no Pitch2Play process is still running;
then inspect the recorded UID and UID validity in both the source mailbox and
trash. After resolving the uncertain outcome, remove the marker manually to
allow the next run. A marker can also remain when failure happened before the
move; review it just as carefully.
Both move paths require IMAP `MOVE` or `UIDPLUS`, and check that the UID
is no longer in the source mailbox. It does not verify the copy in trash.

## 🚨 Troubleshooting

### Common Issues

**"No albums found in email"**
- Check if the email subject matches exactly: "10 Best Reviewed Albums of the Week"
- Verify the email is from `newsletter@pitchfork.com`

**"Spotify authentication failed"**
- Run `npm run auth` to re-authenticate
- Check your Spotify app credentials

**"Email connection failed"**
- Verify your email credentials
- For iCloud, ensure you're using an app-specific password
- Check if IMAP is enabled for your email account

**"No albums found on Spotify"**
- Some albums might not be available on Spotify
- The script will log which albums couldn't be found

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch: `git checkout -b feature-name`
3. Make your changes
4. Commit your changes: `git commit -m 'Add some feature'`
5. Push to the branch: `git push origin feature-name`
6. Submit a pull request

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## ⚠️ Disclaimer

This tool is for personal use only. Please respect Spotify's Terms of Service and Pitchfork's content policies. The authors are not responsible for any misuse of this software.

## 🙏 Acknowledgments

- Pitchfork for their excellent music journalism
- Spotify for their comprehensive API
- The open-source community for the amazing tools that made this possible
