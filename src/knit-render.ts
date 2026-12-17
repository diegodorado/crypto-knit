// The knitted look (knit.frag) drawn once per change: one quad, the pattern as a texture, no
// animation loop. Used by the drawing canvas and the import preview.
import knitShader from './knit.frag?raw'

const VERTEX = `
attribute vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }
`

export class KnitRenderer {
  private gl: WebGLRenderingContext
  private program: WebGLProgram
  private texture: WebGLTexture
  private uniforms: Record<'resolution' | 'texResolution' | 'tex', WebGLUniformLocation | null>

  constructor(readonly canvas: HTMLCanvasElement) {
    // kept after drawing, so the canvas can be saved as an image
    const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, premultipliedAlpha: false })
    if (!gl) throw new Error('WebGL is not available')
    this.gl = gl
    this.program = gl.createProgram()!
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, knitShader],
    ] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, src)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader: ${gl.getShaderInfoLog(shader)}`)
      gl.attachShader(this.program, shader)
    }
    gl.linkProgram(this.program)
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS))
      throw new Error(`Shader: ${gl.getProgramInfoLog(this.program)}`)
    gl.useProgram(this.program)
    // two triangles over the whole canvas
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW)
    const position = gl.getAttribLocation(this.program, 'a_position')
    gl.enableVertexAttribArray(position)
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)
    // one texel per stitch, sampled as is (any size: clamped, no mipmaps)
    this.texture = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    // the pattern's first row at the top (GL counts rows from the bottom)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    this.uniforms = {
      resolution: gl.getUniformLocation(this.program, 'u_resolution'),
      texResolution: gl.getUniformLocation(this.program, 'u_tex0Resolution'),
      tex: gl.getUniformLocation(this.program, 'u_tex0'),
    }
  }

  /**
   * Draw `pattern` (one pixel per stitch) knitted, filling the canvas at its shown size (or
   * `cssW` x `cssH`), at the screen's pixel density (or `dpr` pixels per unit).
   */
  draw(
    pattern: HTMLCanvasElement | ImageData,
    cssW = this.canvas.clientWidth,
    cssH = this.canvas.clientHeight,
    dpr = window.devicePixelRatio || 1,
  ) {
    const { gl, canvas } = this
    const w = Math.max(1, Math.round(cssW * dpr))
    const h = Math.max(1, Math.round(cssH * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    gl.viewport(0, 0, w, h)
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pattern)
    gl.uniform2f(this.uniforms.resolution, w, h)
    gl.uniform2f(this.uniforms.texResolution, pattern.width, pattern.height)
    gl.uniform1i(this.uniforms.tex, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 6)
  }

  /** Give the GPU context back now (browsers allow only a few at once), for a renderer used once. */
  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
