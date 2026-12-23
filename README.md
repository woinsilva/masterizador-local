# Masterizador local

Painel em React e Vite, API em Go e processamento com FFmpeg. Funciona em loopback, com um arquivo de cada vez. Aceita WAV, MP3 e FLAC de até 100 MiB e devolve WAV PCM de 24 bits.

## Executar

Instale Go 1.22 ou superior, FFmpeg no PATH e Node.js compatível com Vite 8 (22.12+ na série 22 ou 24 LTS). Execute a partir da pasta `masterizador`:

```powershell
npm.cmd --prefix frontend ci
npm.cmd --prefix frontend run build
go run .
```

Abra [o painel local](http://127.0.0.1:8765). Em desenvolvimento, execute também `npm.cmd --prefix frontend run dev` e abra [o servidor Vite](http://127.0.0.1:5173).

## API para gerar vídeos

Envie um arquivo como `multipart/form-data` no campo `file`. O corpo da resposta bem-sucedida é o WAV. O cabeçalho `X-Mastering-Report` contém um objeto JSON com `before` e `after` (campos `lufs` e `dbtp`), `gainDb` e `peakLimited`. Os valores se referem às duas faixas completas.

```powershell
curl.exe --fail --show-error -F "file=@musica.mp3" http://127.0.0.1:8765/api/master -o musica-master.wav
```

Os parâmetros de consulta são opcionais.

| Parâmetro | Padrão | Intervalo |
| --- | ---: | ---: |
| `targetLufs` | −14 | −24 a −9 |
| `ceilingDbtp` | −1 | −3 a −0,5 |

Erros da API retornam um status HTTP e um objeto JSON com o campo `error`. A integração de vídeo pode usar o WAV diretamente como entrada de áudio. O processo que chama a API precisa rodar no mesmo computador.

## Decisão automática

O FFmpeg mede o loudness integrado e o pico real da entrada. A API calcula um ganho fixo para aproximar a faixa do alvo, com aumento máximo de 12 dB e margem de 0,15 dB abaixo do teto de pico. Quando os picos restringem o ganho, a saída pode ficar abaixo do alvo. A API mede o WAV gerado para validar o teto de pico.

O ganho fixo preserva a relação de volume entre as partes da música. Esta primeira versão usa somente ganho, com o objetivo de preservar o timbre e a dinâmica. A calibração auditiva com músicas variadas fica pendente. O modo de volume igualado afeta somente a escuta no painel.
