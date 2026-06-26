# Static deploy of the Wathba git-hooks presentation deck.
# nginx serves presentation/ at the domain root; TLS is terminated upstream by
# Dokploy/Traefik (Let's Encrypt), so the container only speaks plain HTTP.
FROM nginx:1.27-alpine
COPY presentation/ /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
