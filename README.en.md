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

### 1. Download the Ready-to-Use Release
1. Open the **[Releases](https://github.com/gzw-creator/orca-latex-sync/releases)** page of this repository.
2. Download the latest release archive (e.g., `latex-sync-v0.1.0.zip`), which already bundles all runtime dependencies.
3. Extract the archive to a permanent folder on your machine (e.g., `D:\orca-plugins\latex-sync`).

### 2. Add and Enable in Orca
1. Open Orca and go to **Settings → Plugins**.
2. Under **Development folders**, add the extracted `latex-sync` folder.
3. Review and click **Approve / Enable** to grant the required permissions (plugin settings, workspace info, and opening files in Orca editor tabs).
4. Click the cloud icon in Orca's sidebar to open the **latex-sync** panel.

> To upgrade later, extract the new release archive over the folder and click the reload icon in the top-right corner of the panel.

## Configuration

All settings are managed visually inside the **latex-sync** panel:

- **Language**: Switch between **English** and **Chinese** from the top-right selector.
- **Target Host (Local / Remote Server)**: Choose from the top **Target host** dropdown:
  - **Auto (follow workspace)**: Uses your local machine for local workspaces and accesses remote workspaces directly over SSH.
  - **This computer**: Always operates on local folders.
  - **Remote server**: Click the gear icon to open **Remote server connections**. Pick an alias directly from your local `~/.ssh/config` or enter `user@host` and optional SSH port (nothing needs to be installed on the remote server), click **Test connection**, and save (stored privately on your machine; see [remote-hosts.example.json](remote-hosts.example.json)).
- **Project Site**: Choose **CSTCloud**, **Overleaf**, or click the globe icon to add any **custom Overleaf-compatible site URL** (sessions are kept isolated per site).

## Workflow

1. **Sign In**: Select your project site and click **Sign in**. Complete authentication in the official sign-in dialog; once verified, the dialog closes automatically and loads your projects.
2. **Start Project Sync** (two icons on the top right of the project section):
   - **New project (`+`)**: Enter a project name and pick an **empty local folder** (with no same-name remote project) to create a starter project and start syncing.
   - **Pull project (`↓`)**: Pick a remote project and an **empty local folder** to download all project files and start two-way sync.
3. **Edit Locally & Compile Online**:
   - Click any file in the **Project files** tree under **Current project** to open it in a new Orca editor tab. Saving automatically pushes updates to CSTCloud / Overleaf for fast online compilation.
   - Use the **Rename** icon to rename both the remote project and local folder together (remote web renames also sync back automatically), the **Delete** icon to safely move the local folder to a recoverable directory and optionally trash the remote copy, and the **History** icon to switch between valid prior bindings.
   - Click the top-right **Reload panel** icon anytime to refresh the panel.
