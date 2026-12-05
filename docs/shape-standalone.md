# Instalação do Shape individual

Prepare o pacote com Node 22 a partir da raiz do repositório:

```sh
node scripts/stage-shape.mjs /srv/shape/releases/piloto-01
```

O diretório pai precisa existir. O comando exige um diretório de destino novo e monta o HTML, os scripts públicos, o CSS, os ícones, o manifest e o service worker. Publique o diretório preparado como uma unidade e aponte `/srv/shape/current` para ele. A cada atualização, prepare outro diretório e troque o apontador atomicamente.

No bloco HTTPS do **mesmo hostname da API**, adicione os handlers a seguir antes do handler genérico:

```caddyfile
redir /shape /shape/ 308

handle /api/* {
    header {
        X-Content-Type-Options "nosniff"
        X-Frame-Options "DENY"
        Content-Security-Policy "frame-ancestors 'none'"
    }
    reverse_proxy 127.0.0.1:8080
}

handle_path /shape/* {
    root * /srv/shape/current
    header {
        Cache-Control "no-cache"
        X-Content-Type-Options "nosniff"
        X-Frame-Options "DENY"
        Content-Security-Policy "frame-ancestors 'none'"
    }
    header /manifest.webmanifest Content-Type "application/manifest+json"
    file_server
}
```

Abra `https://<hostname-da-api>/shape/` (ou `/shape/?mode=standalone`) para instalar pelo menu do navegador. No iPhone, abra no Safari e use **Compartilhar → Adicionar à Tela de Início**. O primeiro carregamento e o acesso à API exigem conexão. Depois da instalação do service worker, o navegador guarda os arquivos públicos da interface. Abra o app de novo após o primeiro carregamento para conferir o shell offline. O cache do service worker contém somente arquivos públicos verificados do mesmo pacote. Requisições da API e dados da sessão seguem o fluxo normal da aplicação.

Uma atualização aguarda o fechamento de todas as abas e janelas controladas pelo service worker anterior para ativar. Feche essas janelas do Shape e abra o app novamente para usar a nova versão.

## Operação do serviço piloto

### Serviço `systemd` (`agent.workout_asgi:app`)

```ini
[Unit]
Description=Shape Standalone Pilot API
After=network.target

[Service]
Type=simple
User=shape
Group=shape
WorkingDirectory=/srv/shape/app/services/agent
EnvironmentFile=/etc/shape/pilot.env
ExecStart=/srv/shape/app/.venv/bin/uvicorn agent.workout_asgi:app --host 127.0.0.1 --port 8080 --no-proxy-headers
Restart=on-failure
RestartSec=3
UMask=0077

[Install]
WantedBy=multi-user.target
```

### Código de acesso (`SHAPE_PILOT_ACCESS_CODE`)

Gere um segredo com 32 a 256 caracteres (por exemplo, 48 caracteres URL-safe) e salve em `/etc/shape/pilot.env` com permissão `0600`:

```sh
python3 -c "import secrets; print(secrets.token_urlsafe(36))"
```

Para rotacionar: atualize `SHAPE_PILOT_ACCESS_CODE` em `/etc/shape/pilot.env`, execute `systemctl reload-or-restart shape-pilot.service` e distribua o novo código aos participantes.

### Backup diário do piloto

O script `scripts/backup-shape-pilot.py` usa a API de backup online do SQLite e verifica a integridade da cópia antes de publicar o arquivo. Ele conserva os sete snapshots mais recentes no mesmo servidor. Para recuperação após perda do servidor, é necessária uma cópia externa.

Antes de instalar, confira o usuário de `shape-pilot.service` e o caminho de `SHAPE_PILOT_DB`. Ajuste `User=`, o caminho da origem em `ExecStart=` e o diretório correspondente em `ReadWritePaths=`. A conexão de backup abre o banco para leitura. O SQLite precisa conseguir recriar os arquivos auxiliares WAL e SHM no diretório de origem após o fechamento da última conexão. O systemd cria o diretório privado de destino.

Após aprovação da instalação, a partir da raiz da versão revisada:

```sh
sudo install -D -m 0644 scripts/backup-shape-pilot.py /usr/local/lib/shape/backup-shape-pilot.py
sudo install -m 0644 scripts/systemd/shape-pilot-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start shape-pilot-backup.service
sudo journalctl -u shape-pilot-backup.service -n 10
sudo systemctl enable --now shape-pilot-backup.timer
sudo systemctl list-timers shape-pilot-backup.timer
```

### Banco SQLite (`SHAPE_PILOT_DB`): permissões e backup

Mantenha o diretório do banco acessível apenas ao usuário do serviço (diretório `0700`, banco `0600`). Para copiar manualmente o journal do piloto, confira a origem em `SHAPE_PILOT_DB` e use um destino privado:

```sh
sqlite3 /var/lib/shape-pilot/journal.sqlite3 ".backup '/var/backups/shape/pilot-$(date +%F-%H%M).db'"
```

### Rollback atômico de `/srv/shape/current`

Para ativar uma release nova ou voltar para a anterior sem janela sem arquivos, troque o symlink via `ln -sfn` + `mv -Tf`:

```sh
ln -sfn /srv/shape/releases/piloto-01 /srv/shape/.current.next
mv -Tf /srv/shape/.current.next /srv/shape/current
```
