# Admin Backend Setup

This project includes a private Netlify Function backend for publishing Astro/MDX blog posts directly to GitHub.

## Backend component

- `netlify/functions/create-post.mjs` — secure backend function that creates `.mdx` blog posts in GitHub

Published posts are created at paths like:

```txt
src/content/blog/my-article-uz.mdx
```

The generated frontmatter matches this project’s content schema:

```mdx
---
title: "My Article"
description: "Short description"
date: 2026-04-29
lang: "uz"
tags: ["coding"]
authors: ["enscribe"]
---

Article body...
```

## Required environment variables

Add these in Netlify Dashboard → Site configuration → Environment variables:

```env
ADMIN_PASSWORD=choose_a_strong_private_password
GITHUB_TOKEN=your_fine_grained_github_token
GITHUB_OWNER=your_github_username
GITHUB_REPO=your_repo_name
GITHUB_BRANCH=main
```

## GitHub token permissions

Create a fine-grained GitHub token for only this repository.

It needs repository **Contents: Read and write** permission, because the Netlify Function creates new files in `src/content/blog`.

## Important security note

The GitHub token is used only inside `netlify/functions/create-post.mjs`.
Never put your GitHub token inside browser JavaScript, Astro components, or public files.
