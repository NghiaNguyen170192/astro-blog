---
title: "Moving my home lab from Docker Compose to k3s and GitOps on one small VPS"
date: 2026-11-10
tags: [DevOps, Kubernetes, GitOps, Home Lab]
excerpt: "My self-hosted services (this blog included) started as Docker Compose stacks behind nginx. I moved them to single-node k3s deployed by Flux, with SOPS secrets, a Cloudflare Tunnel instead of open ports, OpenTofu and Ansible. Why each piece, and the two safety rules every app gets by default."
---

This blog runs on a small VPS with 4 GB of RAM, next to a dozen other self-hosted services: an automation tool, notebooks, a wiki-style app, monitoring, a small order management system and more. It started the usual way: **Docker Compose** stacks, with **nginx** as the only process on ports 80 and 443, Let's Encrypt certificates through the Cloudflare DNS API, and a firewall, fail2ban and SSH hardening in front.

It worked, but every change meant SSH, `git pull`, `docker compose up` and hoping I remembered the order. So I moved it to **k3s with GitOps**: the repository describes everything, and the server pulls its own changes.

## The target

```mermaid
flowchart TD
  dev[git push] --> gha[GitHub Actions]
  gha -->|build| ghcr[(GHCR images)]
  gha -->|commit new tag| repo[(Git repo)]
  subgraph server[VPS]
    flux[Flux] -->|polls every minute| repo
    flux --> apps[Deployments]
    cfd[cloudflared] --> traefik[Traefik] --> apps
  end
  apps -->|pull| ghcr
  user[Browser] --> cf[Cloudflare edge, TLS] -->|tunnel| cfd
```

## Why each piece

| Piece | Choice | Why |
| --- | --- | --- |
| Kubernetes | **k3s**, one node | A single binary using about 500 MB of RAM, with Traefik, local-path storage and NetworkPolicy included. Rancher Desktop runs k3s too, so manifests behave the same on my PC. |
| Host setup | **Ansible** | Packages, sysctl, firewall, fail2ban and the k3s install, over SSH and safe to rerun. |
| Cloudflare | **OpenTofu** | The tunnel, DNS records and Access apps are API objects with state. OpenTofu can encrypt its state, which holds the tunnel secret. |
| HTTPS | **Cloudflare Tunnel** | `cloudflared` runs in the cluster and connects **out** to Cloudflare, which handles TLS at the edge. No origin certificates, no certbot cron, and ports 80 and 443 can close. |
| Deploys | **Flux** | The cluster pulls from Git, so GitHub holds no kubeconfig and the Kubernetes API stays closed. Lighter than Argo CD, which matters on 4 GB, and it decrypts SOPS secrets itself. |
| Secrets | **SOPS + age** | Each app's secret file is encrypted in Git; only the cluster has the private key. |
| Registry | **GHCR** | Pushes use the workflow's built-in token, so no registry password is stored anywhere. |

The split between Ansible and OpenTofu took some thought. The rule I settled on: **Ansible for the machine** (things you configure over SSH), **OpenTofu for APIs with state** (things you create through a provider). Each tool does what it's built for.

## The deployment loop

| Event | Result |
| --- | --- |
| Pull request or push | CI renders every kustomization, validates it with **kubeconform**, blocks any plaintext `Secret`, and validates the OpenTofu and Ansible code. |
| Push to `main` touching an app's source | CI builds `ghcr.io/<owner>/<app>:sha-<commit>`, sets the new tag in that app's `kustomization.yaml`, and commits. Flux rolls it out within about a minute. |
| Another repository publishes an image | A `repository_dispatch` event sets the tag the same way, so apps built elsewhere deploy through this repository too. |
| Push touching `k8s/` | Flux applies it. No workflow involved. |

**Rollback** is reverting the tag commit. Flux applies the old tag like any other change, with the same logs and no special access.

## Two safety rules every app gets

Every app's kustomization includes a small Kustomize **component**, so these can't be forgotten:

```yaml
apiVersion: kustomize.config.k8s.io/v1alpha1
kind: Component
resources:
  - networkpolicy.yaml
patches:
  - target:
      kind: PersistentVolumeClaim
    patch: |-
      - op: add
        path: /metadata/annotations
        value:
          kustomize.toolkit.fluxcd.io/prune: disabled
      - op: add
        path: /spec/storageClassName
        value: local-retain
```

1. **Network isolation.** A `NetworkPolicy` allows traffic into the app's namespace only from pods in the same namespace, from Traefik and from Prometheus. It's the Kubernetes equivalent of the separate Docker networks I had before, and k3s enforces it.
2. **Data safety.** Every PersistentVolumeClaim gets a storage class with reclaim policy **Retain**, and an annotation telling Flux **never to prune it**. If I remove an app from Git by mistake, Flux deletes its workloads but its data stays.

The second rule exists because GitOps makes deletion as easy as a commit. That's great for workloads and terrible for databases.

## Migrating without downtime

k3s ran **next to Docker** during the move. Its Traefik is internal only, with no load balancer on ports 80 and 443, so the live nginx kept serving while I moved stacks one at a time. For each one:

1. Stop the Compose container, scale the new workload to zero.
2. Copy the data with a small script that rsyncs a Docker volume (or host directory) into the new PersistentVolume.
3. Start the workload, switch the hostname to the tunnel, check it.

A `new-service.ps1` script copies a service template (namespace, deployment, service, ingress, encrypted secret placeholder) so new apps start with the right structure and the safety component already included.

## What I learned

- **Pull-based deploys remove a whole class of risk.** Nothing outside the server needs credentials to the cluster.
- **A tunnel beats open ports** for a personal server: no certificates to renew, and the origin isn't reachable directly.
- **Make the safe path the default.** Network isolation and data retention live in a shared component, not in each app's README.
- **Validate manifests in CI.** kubeconform and a plaintext-secret check catch most mistakes before Flux ever sees them.
- **Migrate incrementally.** Running both systems side by side for a while made the move boring, which is the best thing a migration can be.
