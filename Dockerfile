FROM node:22-alpine AS builder
WORKDIR /app

RUN npm config set registry https://registry.npmmirror.com
COPY package.json ./
RUN node -e "const fs=require('fs'),p=JSON.parse(fs.readFileSync('package.json','utf8')); for(const k of ['@electric-sql/pglite','vitest','supertest','@types/supertest','concurrently','tsx']) delete p.devDependencies[k]; fs.writeFileSync('package.json',JSON.stringify(p,null,2));" \
 && npm install

RUN apk add --no-cache nodejs-dev g++ musl-dev zlib-dev go

COPY . .
RUN npm run build

# Build & self-verify C++17 Node-API core accelerator (ABI-stable N-API v8)
RUN mkdir -p /app/dist/native \
 && g++ -O3 -std=c++17 -shared -fPIC -DNAPI_VERSION=8 -Wall -Wextra \
      -I/usr/include/node /app/native/ksb_core.cc -lz -o /app/dist/native/ksb_core.node \
 && node -e "const m=require('/app/dist/native/ksb_core.node'); \
      const v=m.normalizeVectorL2(new Float32Array([3,4])); \
      const png=m.encodeRgbaToPng(new Uint8Array(4*4*4).fill(255),4,4); \
      const cz=m.compareZoj('a \n','a'); \
      if(m.version()!=='ksb-core-cpp/1.0.0') throw new Error('bad version'); \
      if(Math.abs(v[0]-0.6)>1e-4||Math.abs(v[1]-0.8)>1e-4) throw new Error('bad norm'); \
      if(png[0]!==0x89||png[1]!==0x50) throw new Error('bad png'); \
      if(cz.status!=='AC'||cz.resultCode!==4) throw new Error('bad zoj'); \
      console.log('ksb_core.node self-test OK:', m.version());"

# Test & build Go Strangler-Fig edge gateway (stdlib-only, zero external deps)
RUN cd /app/backend-go \
 && go test -v ./... \
 && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /app/ksb-gateway ./cmd/gateway

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN npm config set registry https://registry.npmmirror.com
COPY package.json ./
RUN node -e "const fs=require('fs'),p=JSON.parse(fs.readFileSync('package.json','utf8')); delete p.devDependencies; fs.writeFileSync('package.json',JSON.stringify(p,null,2));" \
 && npm install --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public
COPY --from=builder /app/ksb-gateway /app/ksb-gateway

# Verify native addon loads cleanly inside slim runner image
RUN node -e "const m=require('/app/dist/native/ksb_core.node'); console.log('runner native OK:', m.version());"

EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["/app/ksb-gateway"]
