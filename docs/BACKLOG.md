# Duck AI Blog | Backlog Técnico e Editorial

## 1. Mascote 3D v2 (Olhos e Pálpebras Nativos no Blender)
- **Contexto:** O modelo atual `public/models/duck-rigged.glb` já entrega boa expressividade com giro de cabeça, *head tilt*, respiração, asas/pernas (`duckLimbsAnim.ts`), gesto de "certinho" e iluminação Obsidian reativa, usando os olhos originais pintados na malha.
- **Próximo salto visual (sem esferas procedurais sobrepostas):**
  - **Caminho A (Blender MCP local no Windows):** Usar um cliente MCP local (Cursor, Claude Desktop ou Windsurf) conectado ao Blender (`localhost:9876`) com `_assets_raw/duck_eyes.blend` para recuar levemente a cavidade ocular original, alinhar `DuckEye_L`, `DuckEye_R`, `DuckEyelid_L` e `DuckEyelid_R` com inspeção visual na viewport e exportar `public/models/duck-rigged-mcp.glb`.
  - **Caminho B (Script Python automatizado):** Criar `_assets_raw/build_duck_eyes_glb.py` medindo os vértices da malha de `duck-rigged.glb` para gerar `duck-rigged-mcp.glb` via linha de comando (`blender --background --python ...`).
- **Infraestrutura já pronta:** `src/lib/duckThreeEngine.ts` já detecta automaticamente os 4 nós nativos quando presentes no `.glb` e suporta teste A/B via `?model=mcp`.

## 2. Performance e Empacotamento
- [ ] Avaliar *code-splitting* de `three` + `GLTFLoader` (manualChunks no Vite) para eliminar o aviso de chunk > 500 kB no build.
- [ ] Medir Lighthouse (LCP, CLS, TBT) após merge da branch `motion_site` na `main` em produção no Cloudflare Pages.

## 3. Conteúdo e Portfólio
- [ ] Atualizar `src/pages/projetos.astro` e `src/consts.ts` conforme o **Viajador** e o **Mita Aí** avançarem de estágio.
- [ ] Publicar novos artigos nas editorias **Ainda Dá**, **Radar Eleitoral** e **Duck AI** validados com `python scripts/editorial_lint.py`.
