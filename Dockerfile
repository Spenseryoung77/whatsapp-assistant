# Service WhatsApp — l'hôte qui tient la session en continu.
#
# Une image unique, sans étape de compilation : le service est du JavaScript
# simple. Testée pour Render (Web Service, runtime Docker), et utilisable telle
# quelle sur Fly.io, Koyeb, Railway ou un VPS.
FROM node:20-slim

WORKDIR /app

# ffmpeg est fourni par ffmpeg-static (binaire embarqué), mais quelques
# bibliothèques système lui sont nécessaires pour l'encodage Opus.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libstdc++6 ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund

COPY index.js audio.js session-state.js ./

ENV NODE_ENV=production
ENV PORT=8080
# Cache local des clés ; la source de vérité est Supabase (voir session-state.js).
ENV SESSION_DIR=/tmp/.session

EXPOSE 8080

CMD ["node", "index.js"]
