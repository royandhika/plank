FROM node:22-alpine
WORKDIR /app
COPY package.json server.js store.js ./
COPY public/ ./public/
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    OPENBOARD_DATA=/data
VOLUME /data
EXPOSE 4173
CMD ["node", "--experimental-sqlite", "server.js"]
