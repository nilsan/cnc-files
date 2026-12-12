# cnc-files

A folder of CNC jobs on the web. Copy a job into the folder over ssh, open the
page on the tablet at the machine, see each file's name, setup notes and a
preview, and download it.

Live at <https://bf.nottseter.no/cnc/> (password protected).

```sh
scp job.nc bf.nottseter.no:cnc/      # upload
bun install
bun run dev                          # http://localhost:3119, serving ./files
bun test
bun run typecheck
```

## What it shows

For every `.nc`, `.gcode`, `.ngc`, `.gc`, `.tap` or `.cnc` file in the folder,
newest first:

- **Preview**: a plan view of the cutting moves, coloured by depth (darker is
  deeper), with the stock box from the Makera `;@MKR|` header and a blue ring
  at the work origin. Repeated layers are merged, so a 150k-line job is an
  ~80 kB SVG.
- **Facts**: size, date, estimated time, material and deepest Z, from the
  header and the moves.
- **Tools**: the T numbers in tool-change order, with their header names.
- **Notes**: the `( ... )` comment lines near the top of the file, which is
  where knob_pocket and cnc-facing put the setup a person needs at the machine.

The page is read-only. Other files in the folder, dotfiles and subfolders are
neither listed nor served.

## Configuration

| Variable | Default | |
|---|---|---|
| `FILES_DIR` | `./files` (image: `/files`) | the folder to serve |
| `PORT` | `3119` | |
| `HOST` | `0.0.0.0` | |

All links are relative, so it works at `/` or under a prefix the proxy strips.

## Deployment

Pushes to `main` run `.github/workflows/build.yml` (typecheck, tests, then push
`ghcr.io/nilsan/cnc-files`). The image runs as the `cnc-files` stack in Komodo
on bf.nottseter.no, using `deploy/docker-compose.yml`, and Komodo redeploys it
when `:latest` changes. Jobs live in `/home/nilsan/cnc` on the host, mounted
read-only. Caddy (mett-deploy) serves it at `/cnc/` behind basic auth.

## License

[Mozilla Public License 2.0](LICENSE).
