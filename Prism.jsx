import React, { useRef, useEffect, useState, useCallback } from 'react';
import { Renderer, Camera, Transform, Program, Mesh } from 'ogl';

const Prism = ({
  width = '100%',
  height = '100%',
  className = '',
  style = {},
  height: prismHeight = 1.5,
  baseWidth = 1.0,
  glow = 0.5,
  noise = 0.5,
  scale = 1.0,
  hueShift = 0.0,
  bloom = 0.5,
  colorFrequency = 1.0,
  offset = [0, 0, 0],
  transparent = false,
  animationMode = 'rotate', // 'rotate' | 'hover' | '3drotate'
  autoRotate = true,
  rotateSpeed = 1.0,
  hoverIntensity = 0.5,
  mouseSensitivity = 1.0,
  dpr = 1.0,
  alpha = true,
  antialias = true,
  powerPreference = 'high-performance',
  onCreated = () => {},
  onResize = () => {},
  onRender = () => {},
  onPointerMove = () => {},
  onPointerDown = () => {},
  onPointerUp = () => {},
  ...rest
}) => {
  const canvasRef = useRef(null);
  const mountRef = useRef(null);
  const frameRef = useRef(null);
  const rendererRef = useRef(null);
  const sceneRef = useRef(new Transform());
  const cameraRef = useRef(null);
  const meshRef = useRef(null);
  const sizeRef = useRef({ width: 0, height: 0, dpr: 1 });
  const mouseRef = useRef({ x: 0, y: 0, targetX: 0, targetY: 0 });
  const rotationRef = useRef({ x: 0, y: 0, targetX: 0, targetY: 0 });
  const timeRef = useRef(0);
  const resizeObserverRef = useRef(null);
  const isMountedRef = useRef(true);
  const isVisibleRef = useRef(true);

  // Vertex shader
  const vert = `
    attribute vec2 uv;
    attribute vec2 position;
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position, 0, 1);
    }
  `;

  // Fragment shader with raymarching
  const frag = `
    precision highp float;
    uniform float time;
    uniform vec2 resolution;
    uniform vec3 params;
    varying vec2 vUv;
    
    #define MAX_STEPS 100
    #define MAX_DIST 100.0
    #define SURF_DIST 0.001
    #define PI 3.14159265359
    
    // SDF for a pyramid
    float sdPyramid(vec3 p, float h) {
      float m2 = h*h + 0.25;
      p.xz = abs(p.xz);
      p.xz = (p.z>p.x) ? p.zx : p.xz;
      p.xz -= 0.5;
      
      vec3 q = vec3(p.z, h*p.y - 0.5*p.x, h*p.x + 0.5*p.y);
      float s = max(-q.x, 0.0);
      float t = clamp((q.y - 0.5*p.z)/(m2 + 0.25), 0.0, 1.0);
      float a = m2*(q.x + s)*(q.x + s) + q.y*q.y;
      float b = m2*(q.x + 0.5*t)*(q.x + 0.5*t) + (q.y - m2*t)*(q.y - m2*t);
      float d2 = min(q.y, -q.x*m2 - q.y*0.5) > 0.0 ? 0.0 : min(a, b);
      return sqrt((d2 + q.z*q.z)/m2) * sign(max(q.z, -p.y));
    }
    
    // Smooth minimum
    float smin(float a, float b, float k) {
      float h = clamp(0.5 + 0.5*(b-a)/k, 0.0, 1.0);
      return mix(b, a, h) - k*h*(1.0-h);
    }
    
    // Rotate function
    mat2 rot(float a) {
      float s = sin(a), c = cos(a);
      return mat2(c, -s, s, c);
    }
    
    // Get distance to scene
    float getDist(vec3 p) {
      // Base distance (pyramid)
      float d = sdPyramid(p, params.x);
      
      // Add some noise
      if (params.y > 0.0) {
        vec3 q = p * 2.0;
        float n = sin(q.x) * sin(q.y) * sin(q.z) * 0.1 * params.y;
        d += n;
      }
      
      return d;
    }
    
    // Raymarching
    float rayMarch(vec3 ro, vec3 rd) {
      float dO = 0.0;
      float dS;
      for(int i = 0; i < MAX_STEPS; i++) {
        vec3 p = ro + rd * dO;
        dS = getDist(p);
        dO += dS;
        if(dS < SURF_DIST || dO > MAX_DIST) break;
      }
      return dO;
    }
    
    // Get normal
    vec3 getNormal(vec3 p) {
      float d = getDist(p);
      vec2 e = vec2(0.01, 0);
      
      vec3 n = d - vec3(
        getDist(p - e.xyy),
        getDist(p - e.yxy),
        getDist(p - e.yyx)
      );
      
      return normalize(n);
    }
    
    // Get light
    float getLight(vec3 p) {
      vec3 lightPos = vec3(2, 5, 4);
      lightPos.xz += vec2(sin(time), cos(time)) * 2.0;
      
      vec3 l = normalize(lightPos - p);
      vec3 n = getNormal(p);
      
      float diff = clamp(dot(n, l), 0.0, 1.0);
      
      // Shadows
      float d = rayMarch(p + n * SURF_DIST * 2.0, l);
      if(d < length(lightPos - p)) diff *= 0.1;
      
      return diff;
    }
    
    // Hue shift
    vec3 hueShift(vec3 color, float hue) {
      const vec3 k = vec3(0.57735, 0.57735, 0.57735);
      float cosAngle = cos(hue);
      return vec3(color * cosAngle + cross(k, color) * sin(hue) + k * dot(k, color) * (1.0 - cosAngle));
    }
    
    void main() {
      // Normalized pixel coordinates (from -1 to 1)
      vec2 uv = (vUv - 0.5) * 2.0;
      uv.x *= resolution.x / resolution.y;
      
      // Time varying pixel color
      vec3 col = vec3(0.0);
      
      // Camera setup
      vec3 ro = vec3(0, 0, 3);
      vec3 rd = normalize(vec3(uv, -1.0));
      
      // Rotate camera based on mouse
      rd.yz *= rot(-rotationRef.current.targetY * 0.5);
      rd.xz *= rot(-rotationRef.current.targetX * 0.5);
      
      // Raymarch
      float d = rayMarch(ro, rd);
      
      // Shading
      if(d < MAX_DIST) {
        vec3 p = ro + rd * d;
        vec3 n = getNormal(p);
        
        // Lighting
        float diff = getLight(p);
        
        // Base color with hue shift
        vec3 baseColor = 0.5 + 0.5 * cos(2.0 * PI * (params.z * colorFrequency + vec3(0.0, 0.33, 0.67)));
        baseColor = hueShift(baseColor, hueShift);
        
        // Apply lighting
        col = baseColor * diff;
        
        // Add glow
        if(glow > 0.0) {
          float glowAmount = 1.0 - smoothstep(0.0, 1.0, d / MAX_DIST);
          col += baseColor * glow * glowAmount * 2.0;
        }
        
        // Add bloom
        if(bloom > 0.0) {
          float bloomAmount = smoothstep(0.7, 1.0, diff);
          col += baseColor * bloom * bloomAmount * 2.0;
        }
        
        // Gamma correction
        col = pow(col, vec3(0.4545));
      } else {
        // Background
        col = vec3(0.02);
      }
      
      // Output to screen
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  // Initialize WebGL
  const init = useCallback(() => {
    if (!canvasRef.current || !mountRef.current) return;

    // Create renderer
    const renderer = new Renderer({
      canvas: canvasRef.current,
      width: mountRef.current.clientWidth,
      height: mountRef.current.clientHeight,
      dpr: Math.min(window.devicePixelRatio, 2) * dpr,
      alpha,
      antialias,
      powerPreference,
    });
    
    rendererRef.current = renderer;
    const gl = renderer.gl;
    
    // Set up camera
    const camera = new Camera(gl, { fov: 50 });
    camera.position.z = 3;
    cameraRef.current = camera;
    
    // Set up scene
    const scene = sceneRef.current;
    
    // Create mesh
    const geometry = new Triangle(gl);
    
    const program = new Program(gl, {
      vertex: vert,
      fragment: frag,
      uniforms: {
        time: { value: 0 },
        resolution: { value: [renderer.width, renderer.height] },
        params: { value: [prismHeight, noise, 0] },
      },
      transparent,
    });
    
    const mesh = new Mesh(gl, { geometry, program });
    mesh.setParent(scene);
    meshRef.current = mesh;
    
    // Store size
    sizeRef.current = {
      width: renderer.width,
      height: renderer.height,
      dpr: renderer.dpr,
    };
    
    // Call onCreated callback
    if (typeof onCreated === 'function') {
      onCreated({ gl, scene, camera, renderer, mesh });
    }
    
    // Start animation loop
    animate();
    
    return () => {
      // Cleanup
      if (renderer) {
        renderer.setSize(0, 0);
        renderer.gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    };
  }, [alpha, antialias, dpr, powerPreference, transparent, onCreated]);
  
  // Animation loop
  const animate = useCallback(() => {
    if (!isMountedRef.current || !isVisibleRef.current) return;
    
    frameRef.current = requestAnimationFrame(animate);
    
    const now = performance.now() * 0.001; // Convert to seconds
    const deltaTime = now - timeRef.current;
    timeRef.current = now;
    
    const { scene } = sceneRef.current;
    const { renderer } = rendererRef.current || {};
    const { mesh } = meshRef.current || {};
    
    if (!scene || !renderer || !mesh) return;
    
    // Update time uniform
    if (mesh.program.uniforms.time) {
      mesh.program.uniforms.time.value = now;
    }
    
    // Update rotation based on animation mode
    if (autoRotate) {
      switch (animationMode) {
        case 'rotate':
          rotationRef.current.targetX = Math.sin(now * 0.5 * rotateSpeed) * 0.5;
          rotationRef.current.targetY = now * 0.25 * rotateSpeed;
          break;
          
        case 'hover':
          // Smooth follow for hover effect
          rotationRef.current.x += (rotationRef.current.targetX - rotationRef.current.x) * 0.1;
          rotationRef.current.y += (rotationRef.current.targetY - rotationRef.current.y) * 0.1;
          break;
          
        case '3drotate':
          rotationRef.current.targetX = now * 0.2 * rotateSpeed;
          rotationRef.current.targetY = now * 0.15 * rotateSpeed;
          break;
          
        default:
          break;
      }
      
      // Apply rotation
      mesh.rotation.x = rotationRef.current.x;
      mesh.rotation.y = rotationRef.current.y;
    }
    
    // Update uniforms
    if (mesh.program.uniforms.params) {
      mesh.program.uniforms.params.value[0] = prismHeight;
      mesh.program.uniforms.params.value[1] = noise;
      mesh.program.uniforms.params.value[2] = now * 0.5; // For color animation
    }
    
    // Render
    renderer.render({ scene, camera: cameraRef.current });
    
    // Call onRender callback
    if (typeof onRender === 'function') {
      onRender({ time: now, deltaTime });
    }
  }, [animationMode, autoRotate, rotateSpeed, onRender]);
  
  // Handle resize
  const handleResize = useCallback(() => {
    if (!mountRef.current || !rendererRef.current) return;
    
    const { clientWidth: width, clientHeight: height } = mountRef.current;
    const { renderer } = rendererRef.current;
    
    renderer.setSize(width, height);
    
    if (cameraRef.current) {
      cameraRef.current.perspective({
        aspect: width / height,
      });
    }
    
    if (meshRef.current?.program?.uniforms?.resolution) {
      meshRef.current.program.uniforms.resolution.value = [width, height];
    }
    
    // Update size ref
    sizeRef.current = {
      width,
      height,
      dpr: renderer.dpr,
    };
    
    // Call onResize callback
    if (typeof onResize === 'function') {
      onResize({ width, height, dpr: renderer.dpr });
    }
  }, [onResize]);
  
  // Handle mouse move
  const handleMouseMove = useCallback((event) => {
    if (animationMode !== 'hover' || !autoRotate) return;
    
    const { clientX, clientY } = event;
    const { width, height } = sizeRef.current;
    
    // Normalize mouse position to -1 to 1
    mouseRef.current.x = (clientX / width) * 2 - 1;
    mouseRef.current.y = -(clientY / height) * 2 + 1;
    
    // Update target rotation with sensitivity
    rotationRef.current.targetX = mouseRef.current.y * 0.5 * mouseSensitivity;
    rotationRef.current.targetY = mouseRef.current.x * 0.5 * mouseSensitivity;
    
    // Call onPointerMove callback
    if (typeof onPointerMove === 'function') {
      onPointerMove({
        x: clientX,
        y: clientY,
        normalizedX: mouseRef.current.x,
        normalizedY: mouseRef.current.y,
        targetRotation: { ...rotationRef.current },
      });
    }
  }, [animationMode, autoRotate, mouseSensitivity, onPointerMove]);
  
  // Handle visibility change
  const handleVisibilityChange = useCallback(() => {
    isVisibleRef.current = !document.hidden;
    
    if (isVisibleRef.current) {
      // Resume animation
      timeRef.current = performance.now() * 0.001;
      animate();
    }
  }, [animate]);
  
  // Set up event listeners
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    
    // Initialize
    init();
    
    // Set up resize observer
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserverRef.current = new ResizeObserver(handleResize);
      resizeObserverRef.current.observe(mount);
    } else {
      // Fallback to window resize
      window.addEventListener('resize', handleResize);
    }
    
    // Add event listeners
    if (animationMode === 'hover') {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('touchmove', handleMouseMove, { passive: true });
    }
    
    window.addEventListener('visibilitychange', handleVisibilityChange);
    
    // Cleanup
    return () => {
      if (resizeObserverRef.current) {
        resizeObserverRef.current.disconnect();
      } else {
        window.removeEventListener('resize', handleResize);
      }
      
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('touchmove', handleMouseMove);
      window.removeEventListener('visibilitychange', handleVisibilityChange);
      
      if (frameRef.current) {
        cancelAnimationFrame(frameRef.current);
      }
      
      isMountedRef.current = false;
    };
  }, [init, handleResize, handleMouseMove, handleVisibilityChange, animationMode]);
  
  // Handle prop changes
  useEffect(() => {
    if (!meshRef.current) return;
    
    const { mesh } = meshRef.current;
    
    // Update uniforms when props change
    if (mesh?.program?.uniforms) {
      const { uniforms } = mesh.program;
      
      if (uniforms.params) {
        uniforms.params.value[0] = prismHeight;
        uniforms.params.value[1] = noise;
      }
      
      // Trigger re-render
      mesh.program.needsUpdate = true;
    }
  }, [prismHeight, noise, scale, hueShift, bloom, colorFrequency, offset, transparent]);
  
  // Handle window blur/focus
  useEffect(() => {
    const handleBlur = () => {
      if (typeof onBlur === 'function') onBlur();
    };
    
    const handleFocus = () => {
      if (typeof onFocus === 'function') onFocus();
    };
    
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    
    return () => {
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
    };
  }, [onBlur, onFocus]);
  
  // Render
  return (
    <div
      ref={mountRef}
      className={`prism-container ${className}`}
      style={{
        position: 'relative',
        width,
        height,
        overflow: 'hidden',
        ...style,
      }}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      {...rest}
    >
      <canvas
        ref={canvasRef}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
        }}
      />
    </div>
  );
};

export default Prism;

// Simple triangle geometry for full-screen quad
class Triangle {
  constructor(gl) {
    this.gl = gl;
    
    // Create buffers
    this.position = new Float32Array([-1, -1, 3, -1, -1, 3]);
    this.uv = new Float32Array([0, 0, 2, 0, 0, 2]);
    
    // Create VAO
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    
    // Position buffer
    this.positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.position, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    
    // UV buffer
    this.uvBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    
    // Cleanup
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
  
  render() {
    this.gl.bindVertexArray(this.vao);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }
}
