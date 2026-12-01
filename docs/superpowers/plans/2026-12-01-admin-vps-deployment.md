# Admin VPS Deployment Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Deploy the admin web and API to the existing VPS with MinIO and automated GitHub deployment.
**Architecture:** Isolate services and volumes in a dedicated Compose project; route dev.nakeshomecare.com through the existing Laravel Nginx, with persistent host-mounted proxy configuration and shared TLS renewal. Build versioned images via GitHub Actions and invoke a dedicated forced-command SSH deploy key.
**Tech Stack:** Docker Compose, Nginx, PostgreSQL 16, MinIO, GitHub Actions, GHCR, Let's Encrypt.
**Spec:** docs/superpowers/specs/2026-12-01-admin-vps-deployment-design.md

## Global Constraints

- Preserve Laravel operation and data; validate Nginx before reload.
- Keep runtime secrets out of Git; isolate application data and deploy credentials.
- Require valid DNS before issuing certificates or enabling public HTTPS.

## Review Focus

- Proxy config persists through Laravel container recreation: inspect mount and recreate behavior.
- Laravel existing HTTPS and health checks continue working: verify before and after reload.
- Migrations precede API rollout and failure prevents rollout: inspect script and execute checks.
- Database and MinIO credentials and volumes remain private and persistent: inspect compose config.
- New images are pulled by immutable revision where feasible: validate workflow and deploy script.

## Tasks

1. Inspect GitHub access, DNS, existing proxy and deployment credentials without disclosing secrets.
2. Implement dedicated production Compose, deploy script, proxy configuration and workflow; validate shell and Compose configuration.
3. Build and validate application images and MinIO; set up VPS secrets and isolated services, preserving existing data.
4. Once DNS resolves, configure and verify proxy, obtain TLS certificate and validate both applications.
5. Configure scoped GitHub Actions secrets and SSH key, verify the workflow on the intended branch, and document operation and rollback.
