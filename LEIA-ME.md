# Vila do Cerrado: multiplayer

## O que tem aqui

- `public/index.html`: o jogo. Aberto direto (dois cliques), funciona sozinho, sem multiplayer.
- `server.js`: o servidor. Entrega o jogo e mostra todo mundo para todo mundo.
- `package.json`: lista o único pacote usado (`ws`, para WebSocket).

## Jogar com amigos no mesmo Wi-Fi

1. Instale o Node.js 18 ou mais novo: https://nodejs.org (versão LTS).
2. Abra o terminal nesta pasta e rode, só na primeira vez:
   ```
   npm install
   ```
3. Ligue o servidor:
   ```
   npm start
   ```
4. O terminal mostra dois endereços:
   - `http://localhost:3000` é para você, neste computador.
   - `http://192.168.x.x:3000` é para os amigos no mesmo Wi-Fi (celular também funciona).
5. Cada um digita o nome e toca em **Jogar**. Para desligar o servidor, aperte `Ctrl+C`.

Se o Windows perguntar sobre o firewall, permita o acesso em **redes privadas**. Sem isso, os amigos não conseguem entrar.

## Jogar pela internet (de graça, no Render)

1. Suba esta pasta para um repositório no GitHub, **sem** a pasta `node_modules`.
2. Em https://render.com, crie um **Web Service** ligado a esse repositório.
   - Build command: `npm install`
   - Start command: `npm start`
   - Em *Environment*, adicione `TRUST_PROXY` com o valor `1`.
3. O Render dá um link `https://algum-nome.onrender.com`. Mande esse link para os amigos.

No plano grátis, o servidor dorme depois de 15 minutos sem ninguém jogando. A primeira pessoa a entrar depois disso espera uns segundos até ele acordar.

## Configurações (opcionais)

| Variável | Padrão | Para que serve |
|---|---|---|
| `PORT` | 3000 | Porta do servidor |
| `MAX_PLAYERS` | 16 | Máximo de jogadores ao mesmo tempo |
| `MAX_PER_IP` | 4 | Conexões vindas da mesma rede. Na internet, uma casa inteira tem o mesmo IP: aumente se mais de 4 pessoas da mesma casa forem jogar |
| `TRUST_PROXY` | desligado | Ligue (`1`) só no Render, no Railway ou atrás de outro proxy |
| `ALLOWED_ORIGINS` | vazio | Lista de sites que podem conectar, separados por vírgula |

## O que o multiplayer faz e o que não faz

- **Faz:** cada um vê os outros andando, dirigindo carro, moto ou bicicleta, com o nome em cima. Mostra quem entrou e quem saiu, os outros no minimapa e no mapa, e a lista de quem está online (tecla Tab ou toque em "Online").
- **Não faz (ainda):** o trânsito, os pedestres e a polícia são separados para cada jogador. Também não dá para bater, atirar ou pegar carona nos outros jogadores.

## Segurança

- O servidor só entrega o `index.html`. Nenhum outro arquivo da pasta pode ser baixado.
- Tudo que chega dos jogadores é conferido. Nome com símbolos ou código vira só letras e números. Posição fora do mapa, roupa fora da lista e mensagem gigante são descartadas.
- Quem manda mensagens demais, ou abre conexões demais da mesma rede, é desconectado.
- Os nomes aparecem no jogo sempre como texto puro, nunca como HTML.
