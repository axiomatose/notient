FROM node:25-slim
WORKDIR /app
COPY --chown=node:node package*.json ./
RUN npm ci --omit=dev
COPY --chown=node:node . .
RUN mkdir -p /data && chown node:node /data
ENV MCP_DATA_DIR=/data PORT=8799
USER node
EXPOSE 8799
CMD ["node", "http.js"]
