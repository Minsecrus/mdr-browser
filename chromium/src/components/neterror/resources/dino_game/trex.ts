// Copyright 2024 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import {assert} from 'chrome://resources/js/assert.js';

import {DEFAULT_DIMENSIONS, FPS, IS_HIDPI} from './constants.js';
import type {ConfigProvider} from './game_config.js';
import type {GameStateProvider} from './game_state_provider.js';
import type {GeneratedSoundFxProvider} from './generated_sound_fx.js';
import type {ImageSpriteProvider} from './image_sprite_provider.js';
import {CollisionBox} from './offline_sprite_definitions.js';
import type {SpritePosition} from './sprite_position.js';
import {getTimeStamp} from './utils.js';


interface BaseTrexConfig {
  dropVelocity: number;
  flashOff: number;
  flashOn: number;
  height: number;
  heightDuck: number;
  introDuration: number;
  speedDropCoefficient: number;
  spriteWidth: number;
  startXPos: number;
  invertJump: boolean;
  width: number;
  widthDuck: number;
  widthCrashed?: number;
  widthJump?: number;
}

interface TrexJumpConfig {
  gravity: number;
  maxJumpHeight: number;
  minJumpHeight: number;
  initialJumpVelocity: number;
}

type TrexConfig = BaseTrexConfig&TrexJumpConfig;

interface TrexSpritePosition {
  x: number;
  w: number;
  h: number;
  xOffset: number;
}

// Sprite config for alternative game modes.
export type AltGameModeSpriteConfig = TrexConfig&{
  jumping: TrexSpritePosition,
  crashed: TrexSpritePosition,
  running1: TrexSpritePosition,
  running2: TrexSpritePosition,
  ducking1: TrexSpritePosition,
  ducking2: TrexSpritePosition,
  collisionBoxes: CollisionBox[],
};

/**
 * T-rex player config.
 */
const defaultTrexConfig: BaseTrexConfig = {
  dropVelocity: -5,
  flashOff: 175,
  flashOn: 100,
  height: 47,
  heightDuck: 25,
  introDuration: 1500,
  speedDropCoefficient: 3,
  spriteWidth: 262,
  startXPos: 50,
  width: 44,
  widthDuck: 59,
  invertJump: false,
};

const slowJumpConfig: TrexJumpConfig = {
  gravity: 0.25,
  maxJumpHeight: 50,
  minJumpHeight: 45,
  initialJumpVelocity: -20,
};

const normalJumpConfig: TrexJumpConfig = {
  gravity: 0.6,
  maxJumpHeight: 30,
  minJumpHeight: 30,
  initialJumpVelocity: -10,
};

/**
 * Used in collision detection.
 */
const collisionBoxes: {ducking: CollisionBox[], running: CollisionBox[]} = {
  ducking: [new CollisionBox(1, 18, 55, 25)],
  running: [
    new CollisionBox(22, 0, 17, 16),
    new CollisionBox(1, 18, 30, 9),
    new CollisionBox(10, 35, 14, 8),
    new CollisionBox(1, 24, 29, 5),
    new CollisionBox(5, 30, 21, 4),
    new CollisionBox(9, 34, 15, 4),
  ],
};

export enum Status {
  CRASHED,
  DUCKING,
  JUMPING,
  RUNNING,
  WAITING,
}

export type MdrDinoSkin = 'classic'|'cyber'|'cat'|'knight';

interface MdrJumpParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
}

/**
 * Blinking coefficient.
 */
const BLINK_TIMING: number = 7000;

interface FrameInfo {
  frames: number[];
  msPerFrame: number;
}

/**
 * Animation config for different states.
 */
const animFrames: Record<Status, FrameInfo> = {
  [Status.WAITING]: {
    frames: [44, 0],
    msPerFrame: 1000 / 3,
  },
  [Status.RUNNING]: {
    frames: [88, 132],
    msPerFrame: 1000 / 12,
  },
  [Status.CRASHED]: {
    frames: [220],
    msPerFrame: 1000 / 60,
  },
  [Status.JUMPING]: {
    frames: [0],
    msPerFrame: 1000 / 60,
  },
  [Status.DUCKING]: {
    frames: [264, 323],
    msPerFrame: 1000 / 8,
  },
};

export class Trex {
  config: TrexConfig;
  playingIntro: boolean = false;
  xPos: number = 0;
  yPos: number = 0;
  jumpCount: number = 0;
  ducking: boolean = false;
  blinkCount: number = 0;
  jumping: boolean = false;
  speedDrop: boolean = false;

  private canvasCtx: CanvasRenderingContext2D;
  private spritePos: SpritePosition;
  private xInitialPos: number = 0;
  // Position when on the ground.
  private groundYPos: number = 0;
  private currentFrame: number = 0;
  private currentAnimFrames: number[] = [];
  private blinkDelay: number = 0;
  private animStartTime: number = 0;
  private timer: number = 0;
  private msPerFrame: number = 1000 / FPS;
  // Current status.
  private status: Status = Status.WAITING;
  private jumpVelocity: number = 0;
  private reachedMinHeight: boolean = false;
  private altGameModeEnabled: boolean = false;
  private flashing: boolean = false;
  private minJumpHeight: number;
  private resourceProvider: ConfigProvider&GameStateProvider&
      ImageSpriteProvider&GeneratedSoundFxProvider;
  private mdrSkin: MdrDinoSkin = 'classic';
  private mdrAirJumpUsed: boolean = false;
  private mdrShieldActive: boolean = false;
  private mdrShieldPulse: number = 0;
  private mdrParticles: MdrJumpParticle[] = [];


  /**
   * T-rex game character.
   */
  constructor(
      canvas: HTMLCanvasElement, spritePos: SpritePosition,
      resourceProvider: ConfigProvider&GameStateProvider&ImageSpriteProvider&
      GeneratedSoundFxProvider) {
    const canvasContext = canvas.getContext('2d');
    assert(canvasContext);
    this.canvasCtx = canvasContext;
    this.spritePos = spritePos;
    this.resourceProvider = resourceProvider;
    this.config = Object.assign(defaultTrexConfig, normalJumpConfig);

    const runnerDefaultDimensions = DEFAULT_DIMENSIONS;
    const runnerBottomPadding = this.resourceProvider.getConfig().bottomPad;
    assert(runnerDefaultDimensions);
    assert(runnerBottomPadding);
    this.groundYPos = runnerDefaultDimensions.height - this.config.height -
        runnerBottomPadding;

    this.yPos = this.groundYPos;
    this.minJumpHeight = this.groundYPos - this.config.minJumpHeight;

    this.draw(0, 0);
    this.update(0, Status.WAITING);
  }

  /**
   * Assign the appropriate jump parameters based on the game speed.
   */
  enableSlowConfig() {
    const jumpConfig =
        this.resourceProvider.hasSlowdown ? slowJumpConfig : normalJumpConfig;
    this.config = Object.assign(defaultTrexConfig, jumpConfig);

    this.adjustAltGameConfigForSlowSpeed();
  }

  /**
   * Enables the alternative game. Redefines the dino config.
   * @param spritePos New positioning within image sprite.
   */
  enableAltGameMode(spritePos: SpritePosition) {
    this.altGameModeEnabled = true;
    this.spritePos = spritePos;
    const spriteDefinition = this.resourceProvider.getSpriteDefinition();
    assert(spriteDefinition);
    const tRexSpriteDefinition =
        spriteDefinition.tRex as AltGameModeSpriteConfig;
    assert(tRexSpriteDefinition.running1);
    const runnerDefaultDimensions = DEFAULT_DIMENSIONS;


    // Update animation frames.
    animFrames[Status.RUNNING].frames =
        [tRexSpriteDefinition.running1.x, tRexSpriteDefinition.running2.x];
    animFrames[Status.CRASHED].frames = [tRexSpriteDefinition.crashed.x];

    if (typeof tRexSpriteDefinition.jumping.x === 'object') {
      animFrames[Status.JUMPING].frames = tRexSpriteDefinition.jumping.x;
    } else {
      animFrames[Status.JUMPING].frames = [tRexSpriteDefinition.jumping.x];
    }

    animFrames[Status.DUCKING].frames =
        [tRexSpriteDefinition.ducking1.x, tRexSpriteDefinition.ducking2.x];

    // Update Trex config
    this.config.gravity = tRexSpriteDefinition.gravity || this.config.gravity;
    this.config.height = tRexSpriteDefinition.running1.h,
    this.config.initialJumpVelocity = tRexSpriteDefinition.initialJumpVelocity;
    this.config.maxJumpHeight = tRexSpriteDefinition.maxJumpHeight;
    this.config.minJumpHeight = tRexSpriteDefinition.minJumpHeight;
    this.config.width = tRexSpriteDefinition.running1.w;
    this.config.widthCrashed = tRexSpriteDefinition.crashed.w;
    this.config.widthJump = tRexSpriteDefinition.jumping.w;
    this.config.invertJump = tRexSpriteDefinition.invertJump;

    this.adjustAltGameConfigForSlowSpeed(tRexSpriteDefinition.gravity);

    // Adjust bottom horizon placement.
    this.groundYPos = runnerDefaultDimensions.height - this.config.height -
        spriteDefinition.bottomPad;
    this.yPos = this.groundYPos;
    this.reset();
  }

  /**
   * Slow speeds adjustments for the alt game modes.
   */
  private adjustAltGameConfigForSlowSpeed(gravityValue?: number) {
    if (this.resourceProvider.hasSlowdown) {
      if (gravityValue) {
        this.config.gravity = gravityValue / 1.5;
      }
      this.config.minJumpHeight *= 1.5;
      this.config.maxJumpHeight *= 1.5;
      this.config.initialJumpVelocity *= 1.5;
    }
  }

  /**
   * Setter whether dino is flashing.
   */
  setFlashing(status: boolean) {
    this.flashing = status;
  }

  setMdrSkin(skin: MdrDinoSkin) {
    this.mdrSkin = skin;
  }

  getMdrSkin(): MdrDinoSkin {
    return this.mdrSkin;
  }

  setMdrShieldActive(active: boolean) {
    this.mdrShieldActive = active;
  }

  hasMdrAirJumpAvailable(): boolean {
    return this.jumping && !this.mdrAirJumpUsed && !this.ducking;
  }

  /**
   * Trigger a mid-air double jump with crisp pixel burst particles.
   */
  startDoubleJump(speed: number): boolean {
    if (!this.hasMdrAirJumpAvailable()) {
      return false;
    }
    this.mdrAirJumpUsed = true;
    this.speedDrop = false;
    this.reachedMinHeight = false;
    this.jumpVelocity = (this.config.initialJumpVelocity * 0.92) - (speed / 12);
    const footY = this.yPos + this.config.height - 4;
    const centerX = this.xPos + this.config.width * 0.45;
    for (let i = 0; i < 6; i++) {
      this.mdrParticles.push({
        x: centerX + (i - 2.5) * 4,
        y: footY,
        vx: (i - 2.5) * 0.55 - 0.6,
        vy: 0.7 + (i % 2) * 0.45,
        life: 1.0,
      });
    }
    return true;
  }

  /**
   * Setter for the jump velocity.
   * The appropriate drop velocity is also set.
   */
  setJumpVelocity(setting: number) {
    this.config.initialJumpVelocity = -setting;
    this.config.dropVelocity = -setting / 2;
  }

  /**
   * Set the animation status.
   */
  update(deltaTime: number, status?: Status) {
    this.timer += deltaTime;
    this.mdrShieldPulse += deltaTime * 0.006;
    if (this.mdrParticles.length > 0) {
      const dtFactor = Math.max(0.5, deltaTime / (1000 / FPS));
      for (const p of this.mdrParticles) {
        p.x += p.vx * dtFactor;
        p.y += p.vy * dtFactor;
        p.life -= 0.055 * dtFactor;
      }
      this.mdrParticles = this.mdrParticles.filter(p => p.life > 0);
    }

    // Update the status.
    if (status !== undefined) {
      this.status = status;
      this.currentFrame = 0;
      this.msPerFrame = animFrames[status].msPerFrame;
      this.currentAnimFrames = animFrames[status].frames;

      if (status === Status.WAITING) {
        this.animStartTime = getTimeStamp();
        this.setBlinkDelay();
      }
    }
    // Game intro animation, T-rex moves in from the left.
    if (this.playingIntro && this.xPos < this.config.startXPos) {
      this.xPos += Math.round(
          (this.config.startXPos / this.config.introDuration) * deltaTime);
      this.xInitialPos = this.xPos;
    }

    if (this.status === Status.WAITING) {
      this.blink(getTimeStamp());
    } else {
      this.draw(this.currentAnimFrames[this.currentFrame]!, 0);
    }

    // Update the frame position.
    if (!this.flashing && this.timer >= this.msPerFrame) {
      this.currentFrame =
          this.currentFrame === this.currentAnimFrames.length - 1 ?
          0 :
          this.currentFrame + 1;
      this.timer = 0;
    }

    // Speed drop becomes duck if the down key is still being pressed.
    if (this.speedDrop && this.yPos === this.groundYPos) {
      this.speedDrop = false;
      this.setDuck(true);
    }
  }

  /**
   * Draw the t-rex to a particular position.
   */
  draw(x: number, y: number) {
    let sourceX = x;
    let sourceY = y;
    let sourceWidth = this.ducking && this.status !== Status.CRASHED ?
        this.config.widthDuck :
        this.config.width;
    let sourceHeight = this.config.height;
    const outputHeight = sourceHeight;
    if (this.altGameModeEnabled) {
      assert(this.config.widthCrashed);
    }
    const outputWidth =
        this.altGameModeEnabled && this.status === Status.CRASHED ?
        this.config.widthCrashed! :
        this.config.width;

    const runnerImageSprite = this.resourceProvider.getRunnerImageSprite();
    assert(runnerImageSprite);


    // Width of sprite can change on jump or crashed.
    if (this.altGameModeEnabled) {
      if (this.jumping && this.status !== Status.CRASHED) {
        assert(this.config.widthJump);
        sourceWidth = this.config.widthJump;
      } else if (this.status === Status.CRASHED) {
        assert(this.config.widthCrashed);
        sourceWidth = this.config.widthCrashed;
      }
    }

    if (IS_HIDPI) {
      sourceX *= 2;
      sourceY *= 2;
      sourceWidth *= 2;
      sourceHeight *= 2;
    }

    // Adjustments for sprite sheet position.
    sourceX += this.spritePos.x;
    sourceY += this.spritePos.y;

    // Flashing.
    if (this.flashing) {
      if (this.timer < this.config.flashOn) {
        this.canvasCtx.globalAlpha = 0.5;
      } else if (this.timer > this.config.flashOff) {
        this.timer = 0;
      }
    }

    // Ducking.
    let drawnWidth = outputWidth;
    if (this.ducking && this.status !== Status.CRASHED) {
      drawnWidth = this.config.widthDuck;
      this.canvasCtx.drawImage(
          runnerImageSprite, sourceX, sourceY, sourceWidth, sourceHeight,
          this.xPos, this.yPos, this.config.widthDuck, outputHeight);
    } else if (
        this.altGameModeEnabled && this.jumping &&
        this.status !== Status.CRASHED) {
      assert(this.config.widthJump);
      drawnWidth = this.config.widthJump;
      const spriteDefinition = this.resourceProvider.getSpriteDefinition();
      assert(spriteDefinition);
      assert(spriteDefinition.tRex);
      const jumpOffset =
          spriteDefinition.tRex.jumping.xOffset * (IS_HIDPI ? 2 : 1);
      // Jumping with adjustments.
      this.canvasCtx.drawImage(
          runnerImageSprite, sourceX, sourceY, sourceWidth, sourceHeight,
          this.xPos - jumpOffset, this.yPos, this.config.widthJump,
          outputHeight);
    } else {
      // Crashed whilst ducking. Trex is standing up so needs adjustment.
      if (this.ducking && this.status === Status.CRASHED) {
        this.xPos++;
        this.ducking = false;
      }
      // Standing / running
      this.canvasCtx.drawImage(
          runnerImageSprite, sourceX, sourceY, sourceWidth, sourceHeight,
          this.xPos, this.yPos, outputWidth, outputHeight);
    }
    this.drawMdrOverlays(drawnWidth, outputHeight);
    this.canvasCtx.globalAlpha = 1;
  }

  /**
   * Renders selected pixel skin accessories, double-jump burst, and shield aura.
   */
  private drawMdrOverlays(drawnWidth: number, drawnHeight: number) {
    const ctx = this.canvasCtx;
    const isDucking = this.ducking && this.status !== Status.CRASHED;
    const headX = this.xPos + (isDucking ? 34 : 22);
    const headY = this.yPos + (isDucking ? 18 : 2);

    ctx.save();

    // Double-jump air burst particles.
    if (this.mdrParticles.length > 0) {
      for (const p of this.mdrParticles) {
        ctx.globalAlpha = Math.max(0, Math.min(1, p.life));
        ctx.fillStyle = this.mdrSkin === 'cyber' ? '#00bcd4' : '#535353';
        ctx.fillRect(Math.round(p.x), Math.round(p.y), 3, 3);
      }
      ctx.globalAlpha = 1;
    }

    // Minimal crisp pixel-art skin overlays.
    if (this.mdrSkin === 'cyber') {
      // Glowing cyber visor & dorsal circuit accents.
      ctx.fillStyle = '#00d4ff';
      ctx.fillRect(headX + 5, headY + 4, 15, 4);
      ctx.fillStyle = '#ff2a85';
      ctx.fillRect(headX + 16, headY + 5, 3, 2);
      if (!isDucking) {
        ctx.fillStyle = '#00d4ff';
        ctx.fillRect(this.xPos + 11, this.yPos + 20, 3, 3);
        ctx.fillRect(this.xPos + 8, this.yPos + 25, 3, 3);
      }
      if (this.jumping && this.status !== Status.CRASHED) {
        ctx.fillStyle = '#00d4ff';
        ctx.fillRect(this.xPos + 12, this.yPos + drawnHeight - 2, 4, 5);
        ctx.fillRect(this.xPos + 20, this.yPos + drawnHeight - 2, 4, 5);
      }
    } else if (this.mdrSkin === 'cat') {
      // Pixel cat ears, nose, whiskers, and curled tail tip.
      ctx.fillStyle = '#535353';
      ctx.fillRect(headX + 2, headY - 5, 4, 5);
      ctx.fillRect(headX + 3, headY - 7, 2, 2);
      ctx.fillRect(headX + 12, headY - 5, 4, 5);
      ctx.fillRect(headX + 13, headY - 7, 2, 2);
      ctx.fillStyle = '#ff7aa2';
      ctx.fillRect(headX + 3, headY - 4, 2, 3);
      ctx.fillRect(headX + 13, headY - 4, 2, 3);
      ctx.fillRect(headX + 19, headY + 7, 3, 2);
      // Whiskers
      ctx.fillStyle = '#535353';
      ctx.fillRect(headX + 22, headY + 6, 4, 1);
      ctx.fillRect(headX + 22, headY + 9, 4, 1);
      if (!isDucking) {
        ctx.fillRect(this.xPos - 3, this.yPos + 22, 3, 3);
        ctx.fillRect(this.xPos - 5, this.yPos + 19, 3, 3);
      }
    } else if (this.mdrSkin === 'knight') {
      // Pixel knight helm visor + crimson plume crest + buckler accent.
      ctx.fillStyle = '#e53935';
      ctx.fillRect(headX + 2, headY - 6, 10, 3);
      ctx.fillRect(headX - 2, headY - 4, 6, 3);
      ctx.fillStyle = '#78909c';
      ctx.fillRect(headX + 1, headY - 1, 20, 4);
      ctx.fillRect(headX + 14, headY + 3, 7, 7);
      ctx.fillStyle = '#263238';
      ctx.fillRect(headX + 16, headY + 5, 5, 2);
      if (!isDucking) {
        ctx.fillStyle = '#b0bec5';
        ctx.fillRect(this.xPos + 32, this.yPos + 18, 8, 2);
        ctx.fillStyle = '#ffb300';
        ctx.fillRect(this.xPos + 30, this.yPos + 16, 2, 6);
      }
    }

    // Active shield ring aura.
    if (this.mdrShieldActive && this.status !== Status.CRASHED) {
      const cx = this.xPos + drawnWidth / 2;
      const cy = this.yPos + (isDucking ? 30 : drawnHeight / 2);
      const radius = (isDucking ? 26 : 29) + Math.sin(this.mdrShieldPulse) * 1.5;
      ctx.strokeStyle = 'rgba(0, 188, 212, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(0, 188, 212, 0.11)';
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * Sets a random time for the blink to happen.
   */
  private setBlinkDelay() {
    this.blinkDelay = Math.ceil(Math.random() * BLINK_TIMING);
  }

  /**
   * Make t-rex blink at random intervals.
   * @param time Current time in milliseconds.
   */
  private blink(time: number) {
    const deltaTime = time - this.animStartTime;

    if (deltaTime >= this.blinkDelay) {
      this.draw(this.currentAnimFrames[this.currentFrame]!, 0);

      if (this.currentFrame === 1) {
        // Set new random delay to blink.
        this.setBlinkDelay();
        this.animStartTime = time;
        this.blinkCount++;
      }
    }
  }

  /**
   * Initialise a jump.
   */
  startJump(speed: number) {
    if (!this.jumping) {
      this.update(0, Status.JUMPING);
      // Tweak the jump velocity based on the speed.
      this.jumpVelocity = this.config.initialJumpVelocity - (speed / 10);
      this.jumping = true;
      this.reachedMinHeight = false;
      this.speedDrop = false;

      if (this.config.invertJump) {
        this.minJumpHeight = this.groundYPos + this.config.minJumpHeight;
      }
    }
  }

  /**
   * Jump is complete, falling down.
   */
  endJump() {
    if (this.reachedMinHeight && this.jumpVelocity < this.config.dropVelocity) {
      this.jumpVelocity = this.config.dropVelocity;
    }
  }

  /**
   * Update frame for a jump.
   */
  updateJump(deltaTime: number) {
    const msPerFrame = animFrames[this.status].msPerFrame;
    const framesElapsed = deltaTime / msPerFrame;

    // Speed drop makes Trex fall faster.
    if (this.speedDrop) {
      this.yPos += Math.round(
          this.jumpVelocity * this.config.speedDropCoefficient * framesElapsed);
    } else if (this.config.invertJump) {
      this.yPos -= Math.round(this.jumpVelocity * framesElapsed);
    } else {
      this.yPos += Math.round(this.jumpVelocity * framesElapsed);
    }

    if (!this.config.invertJump) {
      const topMargin =
          (this.mdrSkin === 'cat' || this.mdrSkin === 'knight') ? 7 : 0;
      if (this.yPos < topMargin) {
        this.yPos = topMargin;
        if (this.jumpVelocity < 0) {
          this.jumpVelocity = 0;
        }
      }
    }

    this.jumpVelocity += this.config.gravity * framesElapsed;

    // Minimum height has been reached.
    if (this.config.invertJump && (this.yPos > this.minJumpHeight) ||
        !this.config.invertJump && (this.yPos < this.minJumpHeight) ||
        this.speedDrop) {
      this.reachedMinHeight = true;
    }

    // Reached max height.
    if (this.config.invertJump && (this.yPos > -this.config.maxJumpHeight) ||
        !this.config.invertJump && (this.yPos < this.config.maxJumpHeight) ||
        this.speedDrop) {
      this.endJump();
    }

    // Back down at ground level. Jump completed.
    if ((this.config.invertJump && (this.yPos < this.groundYPos)) ||
        (!this.config.invertJump && (this.yPos > this.groundYPos))) {
      this.reset();
      this.jumpCount++;

      if (this.resourceProvider.hasAudioCues) {
        const generatedSoundFx = this.resourceProvider.getGeneratedSoundFx();
        assert(generatedSoundFx);
        generatedSoundFx.loopFootSteps();
      }
    }
  }

  /**
   * Set the speed drop. Immediately cancels the current jump.
   */
  setSpeedDrop() {
    this.speedDrop = true;
    this.jumpVelocity = 1;
  }

  setDuck(isDucking: boolean) {
    if (isDucking && this.status !== Status.DUCKING) {
      this.update(0, Status.DUCKING);
      this.ducking = true;
    } else if (this.status === Status.DUCKING) {
      this.update(0, Status.RUNNING);
      this.ducking = false;
    }
  }

  /**
   * Reset the t-rex to running at start of game.
   */
  reset() {
    this.xPos = this.xInitialPos;
    this.yPos = this.groundYPos;
    this.jumpVelocity = 0;
    this.jumping = false;
    this.mdrAirJumpUsed = false;
    this.ducking = false;
    this.update(0, Status.RUNNING);
    this.speedDrop = false;
    this.jumpCount = 0;
  }

  getCollisionBoxes(): CollisionBox[] {
    return this.ducking ? collisionBoxes.ducking : collisionBoxes.running;
  }
}
