# latex-sync

[简体中文](README.md) | English

**latex-sync** is a visual, real-time two-way LaTeX synchronization plugin for Orca. It keeps local or remote-server LaTeX projects in sync with online LaTeX compilation platforms such as **CSTCloud LaTeX** and **Overleaf**.

## Why latex-sync?

Setting up and maintaining a local LaTeX compilation toolchain (such as TeX Live or MiKTeX) comes with clear friction:
- **Heavy and complex setup**: Full TeX distributions take gigabytes of disk space and often suffer from missing packages or version mismatches.
- **Slow local compilation**: Rebuilding PDFs locally after every edit can be slow and disrupt your writing flow.
- **Limited web editors**: Editing directly in a browser makes it hard to use your favorite local editor, Git workflows, or AI writing/coding assistants.

**latex-sync decouples editing from compilation**:
- **Edit locally at full speed**: Write and refine `.tex`, `.bib`, `.cls`, `.sty`, and project assets on your computer (or remote dev server) with Orca and AI tools.
- **Compile fast in the cloud**: Every local save automatically syncs to **CSTCloud LaTeX** or **Overleaf**, letting you compile and preview PDFs rapidly online without installing a local TeX toolchain.

## Key Features

- **Multi-Site Support**: Built-in support for CSTCloud LaTeX and Overleaf, plus **custom Overleaf-compatible site URLs** (such as university or self-hosted instances), storing each site's session separately.
- **Local-Only & Zero-Install Remote SSH**: Install the plugin once on your local computer; remote server folders are accessed directly over SSH with **nothing to install on the remote server** (no Node.js, plugin, or background daemon required).
- **Zero-CLI Visual Workflow**: No Git cloning or terminal commands required for daily use—sign-in, folder browsing (with direct path editing), project creation, pulling, renaming, deletion confirmation, and remote host setup all live in the panel.
- **Full LaTeX File Coverage**: Real-time two-way sync for text files (`.tex`, `.bib`, `.cls`, `.sty`, etc.) plus pulling of binary assets (`.pdf`, images, fonts).
- **Project File Tree & Native Orca Tabs**: Browse subdirectories and files right under the active project and click any file to open it in a new Orca editor tab.
- **Safe & Responsive**: Determinate bottom progress line for all operations, automatic conflict pausing, recoverable local deletion, and synchronized remote/local renaming.

## Download & Installation

**Requirements**: Orca `>= 1.4.248` and Chrome or Edge installed on your computer (automatically detected by the plugin; no separate browser download needed).

### Option 1: Install via Orca Community Catalog / CLI

- **Open in Orca**: [Open in Orca (Community Catalog)](https://orca.dev/plugins/gzw-creator.cstcloud-latex-sync?catalog=community) · [Plugin Directory Page](https://www.onorca.dev/plugins/gzw-creator/orca-latex-sync)

```bash
orca plugin install gzw-creator/orca-latex-sync
```

> Community installs include the bundled worker dependencies. Interactive browser sign-in uses Playwright lazily; run `npm install --omit=dev` in the installed plugin folder if needed, or use the all-in-one Release archive below.

### Option 2: Download the Ready-to-Use Release Archive (Recommended)
1. Open the **[Releases](https://github.com/gzw-creator/orca-latex-sync/releases)** page of this repository.
2. Download the latest release archive (e.g., `latex-sync-v0.2.0.zip`), which already bundles all runtime dependencies including Playwright.
3. Extract the archive to a permanent folder on your machine (e.g., `D:\orca-plugins\latex-sync`).
4. In Orca, go to **Settings → Plugins → Development folders**, add the extracted `latex-sync` folder, approve the permissions, and click the cloud icon in the sidebar.

> To upgrade later, extract the new release archive over the folder and click the reload icon in the top-right corner of the panel.

## Configuration

All settings are managed visually inside the **latex-sync** panel:

- **Language**: Switch between **English** and **Chinese** from the top-right selector.
- **Target Host (Scoped to Active Orca Workspace)**:
  - In a **local workspace**, the target host is automatically locked to **This computer**.
  - In a **remote workspace**, the target host is automatically scoped to that remote host. Click the gear icon to configure its SSH host alias (picked from `~/.ssh/config` or entered as `user@host`) and optional SSH port—nothing needs to be installed on the remote server—then click **Test connection** and save (stored privately on your machine; see [remote-hosts.example.json](remote-hosts.example.json)).
- **Project Site**: Choose **CSTCloud**, **Overleaf**, or click the globe icon to add any **custom Overleaf-compatible site URL** (sessions are kept isolated per site).

## Workflow

1. **Sign In**: Select your project site and click **Sign in**. Complete authentication in the official sign-in dialog; once verified, the dialog closes automatically and loads your projects.
2. **Start Project Sync** (two icons on the top right of the project section):
   - **New project (`+`)**: Enter an unused project name and choose a local folder containing a `.tex` file. Review the files, then upload and start two-way sync. Choose an empty folder to create a project with a starter `main.tex`.
   - **Pull project (`↓`)**: Pick a remote project and an **empty local folder** to download all project files and start two-way sync.
3. **Edit Locally & Compile Online**:
   - Click any file in the **Project files** tree under **Current project** to open it in a new Orca editor tab. Saving automatically pushes updates to CSTCloud / Overleaf for fast online compilation.
   - Use the **Rename** icon to rename both the remote project and local folder together (remote web renames also sync back automatically), the **Delete** icon to safely move the local folder to a recoverable directory and optionally trash the remote copy, and the **History** icon to switch between valid prior bindings.
   - Click the top-right **Reload panel** icon anytime to refresh the panel.
