# TrainLog

Your own training app. Plain HTML, CSS and JavaScript. No build step, no server, no account.
Data is stored on the device (IndexedDB). Move it between phone and PC with Settings > Export / Import.

## Put it online (free, one time)
IMPORTANT: upload only the files in this folder. NEVER upload `trainlog-import.json` or any backup
file. Web hosting is public, and those files hold your personal data.

GitHub Pages:
1. Create a free account at github.com, then a new repository (public is fine, it only holds app code).
2. Upload everything in this folder (index.html, style.css, sw.js, manifest.webmanifest, js/, icons/).
   Do not upload the tools/ folder's output files.
3. Repository Settings > Pages > Deploy from a branch > main, folder / (root). Save.
4. After a minute your app is at https://<your-name>.github.io/<repository>/

Phone: open the link, then browser menu > Add to Home Screen (iPhone: Safari > Share > Add to Home Screen).
Do this on every device. Each device has its own data.

## Load your HubFit history
1. python tools/convert_backup.py "C:\path\to\hubfit_backup"   (creates trainlog-import.json)
2. Open the app > Settings > Import > Add missing > choose trainlog-import.json

## Updating the app
After changing any file, edit `VERSION` in sw.js (for example trainlog-v2) so devices fetch the new files.
