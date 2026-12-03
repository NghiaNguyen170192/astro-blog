FROM node:lts-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Google AdSense publisher id (ca-pub-...); empty means no ads. See src/components/Analytics.astro.
ARG PUBLIC_ADSENSE_CLIENT=""
# astro build, then pagefind builds the search index into dist/pagefind
RUN npm run build

# Unprivileged nginx: runs as uid 101 and listens on 8080, so the pod can run as non-root.
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
