FROM node:24-slim
WORKDIR /app
COPY scripts/host.ts ./scripts/host.ts
COPY site ./site
ENV HOST=0.0.0.0 DATA_DIR=/data/public
CMD ["node", "--disable-warning=ExperimentalWarning", "scripts/host.ts"]
