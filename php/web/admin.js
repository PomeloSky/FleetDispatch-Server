//---------------------------------------------------------------------
//
// QR Code Generator for JavaScript
//
// Copyright (c) 2009 Kazuhiko Arase
//
// URL: http://www.d-project.com/
//
// Licensed under the MIT license:
//  http://www.opensource.org/licenses/mit-license.php
//
// The word 'QR Code' is registered trademark of
// DENSO WAVE INCORPORATED
//  http://www.denso-wave.com/qrcode/faqpatent-e.html
//
//---------------------------------------------------------------------

var qrcode = function() {

  //---------------------------------------------------------------------
  // qrcode
  //---------------------------------------------------------------------

  /**
   * qrcode
   * @param typeNumber 1 to 40
   * @param errorCorrectionLevel 'L','M','Q','H'
   */
  var qrcode = function(typeNumber, errorCorrectionLevel) {

    var PAD0 = 0xEC;
    var PAD1 = 0x11;

    var _typeNumber = typeNumber;
    var _errorCorrectionLevel = QRErrorCorrectionLevel[errorCorrectionLevel];
    var _modules = null;
    var _moduleCount = 0;
    var _dataCache = null;
    var _dataList = [];

    var _this = {};

    var makeImpl = function(test, maskPattern) {

      _moduleCount = _typeNumber * 4 + 17;
      _modules = function(moduleCount) {
        var modules = new Array(moduleCount);
        for (var row = 0; row < moduleCount; row += 1) {
          modules[row] = new Array(moduleCount);
          for (var col = 0; col < moduleCount; col += 1) {
            modules[row][col] = null;
          }
        }
        return modules;
      }(_moduleCount);

      setupPositionProbePattern(0, 0);
      setupPositionProbePattern(_moduleCount - 7, 0);
      setupPositionProbePattern(0, _moduleCount - 7);
      setupPositionAdjustPattern();
      setupTimingPattern();
      setupTypeInfo(test, maskPattern);

      if (_typeNumber >= 7) {
        setupTypeNumber(test);
      }

      if (_dataCache == null) {
        _dataCache = createData(_typeNumber, _errorCorrectionLevel, _dataList);
      }

      mapData(_dataCache, maskPattern);
    };

    var setupPositionProbePattern = function(row, col) {

      for (var r = -1; r <= 7; r += 1) {

        if (row + r <= -1 || _moduleCount <= row + r) continue;

        for (var c = -1; c <= 7; c += 1) {

          if (col + c <= -1 || _moduleCount <= col + c) continue;

          if ( (0 <= r && r <= 6 && (c == 0 || c == 6) )
              || (0 <= c && c <= 6 && (r == 0 || r == 6) )
              || (2 <= r && r <= 4 && 2 <= c && c <= 4) ) {
            _modules[row + r][col + c] = true;
          } else {
            _modules[row + r][col + c] = false;
          }
        }
      }
    };

    var getBestMaskPattern = function() {

      var minLostPoint = 0;
      var pattern = 0;

      for (var i = 0; i < 8; i += 1) {

        makeImpl(true, i);

        var lostPoint = QRUtil.getLostPoint(_this);

        if (i == 0 || minLostPoint > lostPoint) {
          minLostPoint = lostPoint;
          pattern = i;
        }
      }

      return pattern;
    };

    var setupTimingPattern = function() {

      for (var r = 8; r < _moduleCount - 8; r += 1) {
        if (_modules[r][6] != null) {
          continue;
        }
        _modules[r][6] = (r % 2 == 0);
      }

      for (var c = 8; c < _moduleCount - 8; c += 1) {
        if (_modules[6][c] != null) {
          continue;
        }
        _modules[6][c] = (c % 2 == 0);
      }
    };

    var setupPositionAdjustPattern = function() {

      var pos = QRUtil.getPatternPosition(_typeNumber);

      for (var i = 0; i < pos.length; i += 1) {

        for (var j = 0; j < pos.length; j += 1) {

          var row = pos[i];
          var col = pos[j];

          if (_modules[row][col] != null) {
            continue;
          }

          for (var r = -2; r <= 2; r += 1) {

            for (var c = -2; c <= 2; c += 1) {

              if (r == -2 || r == 2 || c == -2 || c == 2
                  || (r == 0 && c == 0) ) {
                _modules[row + r][col + c] = true;
              } else {
                _modules[row + r][col + c] = false;
              }
            }
          }
        }
      }
    };

    var setupTypeNumber = function(test) {

      var bits = QRUtil.getBCHTypeNumber(_typeNumber);

      for (var i = 0; i < 18; i += 1) {
        var mod = (!test && ( (bits >> i) & 1) == 1);
        _modules[Math.floor(i / 3)][i % 3 + _moduleCount - 8 - 3] = mod;
      }

      for (var i = 0; i < 18; i += 1) {
        var mod = (!test && ( (bits >> i) & 1) == 1);
        _modules[i % 3 + _moduleCount - 8 - 3][Math.floor(i / 3)] = mod;
      }
    };

    var setupTypeInfo = function(test, maskPattern) {

      var data = (_errorCorrectionLevel << 3) | maskPattern;
      var bits = QRUtil.getBCHTypeInfo(data);

      // vertical
      for (var i = 0; i < 15; i += 1) {

        var mod = (!test && ( (bits >> i) & 1) == 1);

        if (i < 6) {
          _modules[i][8] = mod;
        } else if (i < 8) {
          _modules[i + 1][8] = mod;
        } else {
          _modules[_moduleCount - 15 + i][8] = mod;
        }
      }

      // horizontal
      for (var i = 0; i < 15; i += 1) {

        var mod = (!test && ( (bits >> i) & 1) == 1);

        if (i < 8) {
          _modules[8][_moduleCount - i - 1] = mod;
        } else if (i < 9) {
          _modules[8][15 - i - 1 + 1] = mod;
        } else {
          _modules[8][15 - i - 1] = mod;
        }
      }

      // fixed module
      _modules[_moduleCount - 8][8] = (!test);
    };

    var mapData = function(data, maskPattern) {

      var inc = -1;
      var row = _moduleCount - 1;
      var bitIndex = 7;
      var byteIndex = 0;
      var maskFunc = QRUtil.getMaskFunction(maskPattern);

      for (var col = _moduleCount - 1; col > 0; col -= 2) {

        if (col == 6) col -= 1;

        while (true) {

          for (var c = 0; c < 2; c += 1) {

            if (_modules[row][col - c] == null) {

              var dark = false;

              if (byteIndex < data.length) {
                dark = ( ( (data[byteIndex] >>> bitIndex) & 1) == 1);
              }

              var mask = maskFunc(row, col - c);

              if (mask) {
                dark = !dark;
              }

              _modules[row][col - c] = dark;
              bitIndex -= 1;

              if (bitIndex == -1) {
                byteIndex += 1;
                bitIndex = 7;
              }
            }
          }

          row += inc;

          if (row < 0 || _moduleCount <= row) {
            row -= inc;
            inc = -inc;
            break;
          }
        }
      }
    };

    var createBytes = function(buffer, rsBlocks) {

      var offset = 0;

      var maxDcCount = 0;
      var maxEcCount = 0;

      var dcdata = new Array(rsBlocks.length);
      var ecdata = new Array(rsBlocks.length);

      for (var r = 0; r < rsBlocks.length; r += 1) {

        var dcCount = rsBlocks[r].dataCount;
        var ecCount = rsBlocks[r].totalCount - dcCount;

        maxDcCount = Math.max(maxDcCount, dcCount);
        maxEcCount = Math.max(maxEcCount, ecCount);

        dcdata[r] = new Array(dcCount);

        for (var i = 0; i < dcdata[r].length; i += 1) {
          dcdata[r][i] = 0xff & buffer.getBuffer()[i + offset];
        }
        offset += dcCount;

        var rsPoly = QRUtil.getErrorCorrectPolynomial(ecCount);
        var rawPoly = qrPolynomial(dcdata[r], rsPoly.getLength() - 1);

        var modPoly = rawPoly.mod(rsPoly);
        ecdata[r] = new Array(rsPoly.getLength() - 1);
        for (var i = 0; i < ecdata[r].length; i += 1) {
          var modIndex = i + modPoly.getLength() - ecdata[r].length;
          ecdata[r][i] = (modIndex >= 0)? modPoly.getAt(modIndex) : 0;
        }
      }

      var totalCodeCount = 0;
      for (var i = 0; i < rsBlocks.length; i += 1) {
        totalCodeCount += rsBlocks[i].totalCount;
      }

      var data = new Array(totalCodeCount);
      var index = 0;

      for (var i = 0; i < maxDcCount; i += 1) {
        for (var r = 0; r < rsBlocks.length; r += 1) {
          if (i < dcdata[r].length) {
            data[index] = dcdata[r][i];
            index += 1;
          }
        }
      }

      for (var i = 0; i < maxEcCount; i += 1) {
        for (var r = 0; r < rsBlocks.length; r += 1) {
          if (i < ecdata[r].length) {
            data[index] = ecdata[r][i];
            index += 1;
          }
        }
      }

      return data;
    };

    var createData = function(typeNumber, errorCorrectionLevel, dataList) {

      var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, errorCorrectionLevel);

      var buffer = qrBitBuffer();

      for (var i = 0; i < dataList.length; i += 1) {
        var data = dataList[i];
        buffer.put(data.getMode(), 4);
        buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
        data.write(buffer);
      }

      // calc num max data.
      var totalDataCount = 0;
      for (var i = 0; i < rsBlocks.length; i += 1) {
        totalDataCount += rsBlocks[i].dataCount;
      }

      if (buffer.getLengthInBits() > totalDataCount * 8) {
        throw 'code length overflow. ('
          + buffer.getLengthInBits()
          + '>'
          + totalDataCount * 8
          + ')';
      }

      // end code
      if (buffer.getLengthInBits() + 4 <= totalDataCount * 8) {
        buffer.put(0, 4);
      }

      // padding
      while (buffer.getLengthInBits() % 8 != 0) {
        buffer.putBit(false);
      }

      // padding
      while (true) {

        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD0, 8);

        if (buffer.getLengthInBits() >= totalDataCount * 8) {
          break;
        }
        buffer.put(PAD1, 8);
      }

      return createBytes(buffer, rsBlocks);
    };

    _this.addData = function(data, mode) {

      mode = mode || 'Byte';

      var newData = null;

      switch(mode) {
      case 'Numeric' :
        newData = qrNumber(data);
        break;
      case 'Alphanumeric' :
        newData = qrAlphaNum(data);
        break;
      case 'Byte' :
        newData = qr8BitByte(data);
        break;
      case 'Kanji' :
        newData = qrKanji(data);
        break;
      default :
        throw 'mode:' + mode;
      }

      _dataList.push(newData);
      _dataCache = null;
    };

    _this.isDark = function(row, col) {
      if (row < 0 || _moduleCount <= row || col < 0 || _moduleCount <= col) {
        throw row + ',' + col;
      }
      return _modules[row][col];
    };

    _this.getModuleCount = function() {
      return _moduleCount;
    };

    _this.make = function() {
      if (_typeNumber < 1) {
        var typeNumber = 1;

        for (; typeNumber < 40; typeNumber++) {
          var rsBlocks = QRRSBlock.getRSBlocks(typeNumber, _errorCorrectionLevel);
          var buffer = qrBitBuffer();

          for (var i = 0; i < _dataList.length; i++) {
            var data = _dataList[i];
            buffer.put(data.getMode(), 4);
            buffer.put(data.getLength(), QRUtil.getLengthInBits(data.getMode(), typeNumber) );
            data.write(buffer);
          }

          var totalDataCount = 0;
          for (var i = 0; i < rsBlocks.length; i++) {
            totalDataCount += rsBlocks[i].dataCount;
          }

          if (buffer.getLengthInBits() <= totalDataCount * 8) {
            break;
          }
        }

        _typeNumber = typeNumber;
      }

      makeImpl(false, getBestMaskPattern() );
    };

    _this.createTableTag = function(cellSize, margin) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var qrHtml = '';

      qrHtml += '<table style="';
      qrHtml += ' border-width: 0px; border-style: none;';
      qrHtml += ' border-collapse: collapse;';
      qrHtml += ' padding: 0px; margin: ' + margin + 'px;';
      qrHtml += '">';
      qrHtml += '<tbody>';

      for (var r = 0; r < _this.getModuleCount(); r += 1) {

        qrHtml += '<tr>';

        for (var c = 0; c < _this.getModuleCount(); c += 1) {
          qrHtml += '<td style="';
          qrHtml += ' border-width: 0px; border-style: none;';
          qrHtml += ' border-collapse: collapse;';
          qrHtml += ' padding: 0px; margin: 0px;';
          qrHtml += ' width: ' + cellSize + 'px;';
          qrHtml += ' height: ' + cellSize + 'px;';
          qrHtml += ' background-color: ';
          qrHtml += _this.isDark(r, c)? '#000000' : '#ffffff';
          qrHtml += ';';
          qrHtml += '"/>';
        }

        qrHtml += '</tr>';
      }

      qrHtml += '</tbody>';
      qrHtml += '</table>';

      return qrHtml;
    };

    _this.createSvgTag = function(cellSize, margin, alt, title) {

      var opts = {};
      if (typeof arguments[0] == 'object') {
        // Called by options.
        opts = arguments[0];
        // overwrite cellSize and margin.
        cellSize = opts.cellSize;
        margin = opts.margin;
        alt = opts.alt;
        title = opts.title;
      }

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      // Compose alt property surrogate
      alt = (typeof alt === 'string') ? {text: alt} : alt || {};
      alt.text = alt.text || null;
      alt.id = (alt.text) ? alt.id || 'qrcode-description' : null;

      // Compose title property surrogate
      title = (typeof title === 'string') ? {text: title} : title || {};
      title.text = title.text || null;
      title.id = (title.text) ? title.id || 'qrcode-title' : null;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var c, mc, r, mr, qrSvg='', rect;

      rect = 'l' + cellSize + ',0 0,' + cellSize +
        ' -' + cellSize + ',0 0,-' + cellSize + 'z ';

      qrSvg += '<svg version="1.1" xmlns="http://www.w3.org/2000/svg"';
      qrSvg += !opts.scalable ? ' width="' + size + 'px" height="' + size + 'px"' : '';
      qrSvg += ' viewBox="0 0 ' + size + ' ' + size + '" ';
      qrSvg += ' preserveAspectRatio="xMinYMin meet"';
      qrSvg += (title.text || alt.text) ? ' role="img" aria-labelledby="' +
          escapeXml([title.id, alt.id].join(' ').trim() ) + '"' : '';
      qrSvg += '>';
      qrSvg += (title.text) ? '<title id="' + escapeXml(title.id) + '">' +
          escapeXml(title.text) + '</title>' : '';
      qrSvg += (alt.text) ? '<description id="' + escapeXml(alt.id) + '">' +
          escapeXml(alt.text) + '</description>' : '';
      qrSvg += '<rect width="100%" height="100%" fill="white" cx="0" cy="0"/>';
      qrSvg += '<path d="';

      for (r = 0; r < _this.getModuleCount(); r += 1) {
        mr = r * cellSize + margin;
        for (c = 0; c < _this.getModuleCount(); c += 1) {
          if (_this.isDark(r, c) ) {
            mc = c*cellSize+margin;
            qrSvg += 'M' + mc + ',' + mr + rect;
          }
        }
      }

      qrSvg += '" stroke="transparent" fill="black"/>';
      qrSvg += '</svg>';

      return qrSvg;
    };

    _this.createDataURL = function(cellSize, margin) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      return createDataURL(size, size, function(x, y) {
        if (min <= x && x < max && min <= y && y < max) {
          var c = Math.floor( (x - min) / cellSize);
          var r = Math.floor( (y - min) / cellSize);
          return _this.isDark(r, c)? 0 : 1;
        } else {
          return 1;
        }
      } );
    };

    _this.createImgTag = function(cellSize, margin, alt) {

      cellSize = cellSize || 2;
      margin = (typeof margin == 'undefined')? cellSize * 4 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;

      var img = '';
      img += '<img';
      img += '\u0020src="';
      img += _this.createDataURL(cellSize, margin);
      img += '"';
      img += '\u0020width="';
      img += size;
      img += '"';
      img += '\u0020height="';
      img += size;
      img += '"';
      if (alt) {
        img += '\u0020alt="';
        img += escapeXml(alt);
        img += '"';
      }
      img += '/>';

      return img;
    };

    var escapeXml = function(s) {
      var escaped = '';
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charAt(i);
        switch(c) {
        case '<': escaped += '&lt;'; break;
        case '>': escaped += '&gt;'; break;
        case '&': escaped += '&amp;'; break;
        case '"': escaped += '&quot;'; break;
        default : escaped += c; break;
        }
      }
      return escaped;
    };

    var _createHalfASCII = function(margin) {
      var cellSize = 1;
      margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      var y, x, r1, r2, p;

      var blocks = {
        '██': '█',
        '█ ': '▀',
        ' █': '▄',
        '  ': ' '
      };

      var blocksLastLineNoMargin = {
        '██': '▀',
        '█ ': '▀',
        ' █': ' ',
        '  ': ' '
      };

      var ascii = '';
      for (y = 0; y < size; y += 2) {
        r1 = Math.floor((y - min) / cellSize);
        r2 = Math.floor((y + 1 - min) / cellSize);
        for (x = 0; x < size; x += 1) {
          p = '█';

          if (min <= x && x < max && min <= y && y < max && _this.isDark(r1, Math.floor((x - min) / cellSize))) {
            p = ' ';
          }

          if (min <= x && x < max && min <= y+1 && y+1 < max && _this.isDark(r2, Math.floor((x - min) / cellSize))) {
            p += ' ';
          }
          else {
            p += '█';
          }

          // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
          ascii += (margin < 1 && y+1 >= max) ? blocksLastLineNoMargin[p] : blocks[p];
        }

        ascii += '\n';
      }

      if (size % 2 && margin > 0) {
        return ascii.substring(0, ascii.length - size - 1) + Array(size+1).join('▀');
      }

      return ascii.substring(0, ascii.length-1);
    };

    _this.createASCII = function(cellSize, margin) {
      cellSize = cellSize || 1;

      if (cellSize < 2) {
        return _createHalfASCII(margin);
      }

      cellSize -= 1;
      margin = (typeof margin == 'undefined')? cellSize * 2 : margin;

      var size = _this.getModuleCount() * cellSize + margin * 2;
      var min = margin;
      var max = size - margin;

      var y, x, r, p;

      var white = Array(cellSize+1).join('██');
      var black = Array(cellSize+1).join('  ');

      var ascii = '';
      var line = '';
      for (y = 0; y < size; y += 1) {
        r = Math.floor( (y - min) / cellSize);
        line = '';
        for (x = 0; x < size; x += 1) {
          p = 1;

          if (min <= x && x < max && min <= y && y < max && _this.isDark(r, Math.floor((x - min) / cellSize))) {
            p = 0;
          }

          // Output 2 characters per pixel, to create full square. 1 character per pixels gives only half width of square.
          line += p ? white : black;
        }

        for (r = 0; r < cellSize; r += 1) {
          ascii += line + '\n';
        }
      }

      return ascii.substring(0, ascii.length-1);
    };

    _this.renderTo2dContext = function(context, cellSize) {
      cellSize = cellSize || 2;
      var length = _this.getModuleCount();
      for (var row = 0; row < length; row++) {
        for (var col = 0; col < length; col++) {
          context.fillStyle = _this.isDark(row, col) ? 'black' : 'white';
          context.fillRect(col * cellSize, row * cellSize, cellSize, cellSize);
        }
      }
    }

    return _this;
  };

  //---------------------------------------------------------------------
  // qrcode.stringToBytes
  //---------------------------------------------------------------------

  qrcode.stringToBytesFuncs = {
    'default' : function(s) {
      var bytes = [];
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        bytes.push(c & 0xff);
      }
      return bytes;
    }
  };

  qrcode.stringToBytes = qrcode.stringToBytesFuncs['default'];

  //---------------------------------------------------------------------
  // qrcode.createStringToBytes
  //---------------------------------------------------------------------

  /**
   * @param unicodeData base64 string of byte array.
   * [16bit Unicode],[16bit Bytes], ...
   * @param numChars
   */
  qrcode.createStringToBytes = function(unicodeData, numChars) {

    // create conversion map.

    var unicodeMap = function() {

      var bin = base64DecodeInputStream(unicodeData);
      var read = function() {
        var b = bin.read();
        if (b == -1) throw 'eof';
        return b;
      };

      var count = 0;
      var unicodeMap = {};
      while (true) {
        var b0 = bin.read();
        if (b0 == -1) break;
        var b1 = read();
        var b2 = read();
        var b3 = read();
        var k = String.fromCharCode( (b0 << 8) | b1);
        var v = (b2 << 8) | b3;
        unicodeMap[k] = v;
        count += 1;
      }
      if (count != numChars) {
        throw count + ' != ' + numChars;
      }

      return unicodeMap;
    }();

    var unknownChar = '?'.charCodeAt(0);

    return function(s) {
      var bytes = [];
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        if (c < 128) {
          bytes.push(c);
        } else {
          var b = unicodeMap[s.charAt(i)];
          if (typeof b == 'number') {
            if ( (b & 0xff) == b) {
              // 1byte
              bytes.push(b);
            } else {
              // 2bytes
              bytes.push(b >>> 8);
              bytes.push(b & 0xff);
            }
          } else {
            bytes.push(unknownChar);
          }
        }
      }
      return bytes;
    };
  };

  //---------------------------------------------------------------------
  // QRMode
  //---------------------------------------------------------------------

  var QRMode = {
    MODE_NUMBER :    1 << 0,
    MODE_ALPHA_NUM : 1 << 1,
    MODE_8BIT_BYTE : 1 << 2,
    MODE_KANJI :     1 << 3
  };

  //---------------------------------------------------------------------
  // QRErrorCorrectionLevel
  //---------------------------------------------------------------------

  var QRErrorCorrectionLevel = {
    L : 1,
    M : 0,
    Q : 3,
    H : 2
  };

  //---------------------------------------------------------------------
  // QRMaskPattern
  //---------------------------------------------------------------------

  var QRMaskPattern = {
    PATTERN000 : 0,
    PATTERN001 : 1,
    PATTERN010 : 2,
    PATTERN011 : 3,
    PATTERN100 : 4,
    PATTERN101 : 5,
    PATTERN110 : 6,
    PATTERN111 : 7
  };

  //---------------------------------------------------------------------
  // QRUtil
  //---------------------------------------------------------------------

  var QRUtil = function() {

    var PATTERN_POSITION_TABLE = [
      [],
      [6, 18],
      [6, 22],
      [6, 26],
      [6, 30],
      [6, 34],
      [6, 22, 38],
      [6, 24, 42],
      [6, 26, 46],
      [6, 28, 50],
      [6, 30, 54],
      [6, 32, 58],
      [6, 34, 62],
      [6, 26, 46, 66],
      [6, 26, 48, 70],
      [6, 26, 50, 74],
      [6, 30, 54, 78],
      [6, 30, 56, 82],
      [6, 30, 58, 86],
      [6, 34, 62, 90],
      [6, 28, 50, 72, 94],
      [6, 26, 50, 74, 98],
      [6, 30, 54, 78, 102],
      [6, 28, 54, 80, 106],
      [6, 32, 58, 84, 110],
      [6, 30, 58, 86, 114],
      [6, 34, 62, 90, 118],
      [6, 26, 50, 74, 98, 122],
      [6, 30, 54, 78, 102, 126],
      [6, 26, 52, 78, 104, 130],
      [6, 30, 56, 82, 108, 134],
      [6, 34, 60, 86, 112, 138],
      [6, 30, 58, 86, 114, 142],
      [6, 34, 62, 90, 118, 146],
      [6, 30, 54, 78, 102, 126, 150],
      [6, 24, 50, 76, 102, 128, 154],
      [6, 28, 54, 80, 106, 132, 158],
      [6, 32, 58, 84, 110, 136, 162],
      [6, 26, 54, 82, 110, 138, 166],
      [6, 30, 58, 86, 114, 142, 170]
    ];
    var G15 = (1 << 10) | (1 << 8) | (1 << 5) | (1 << 4) | (1 << 2) | (1 << 1) | (1 << 0);
    var G18 = (1 << 12) | (1 << 11) | (1 << 10) | (1 << 9) | (1 << 8) | (1 << 5) | (1 << 2) | (1 << 0);
    var G15_MASK = (1 << 14) | (1 << 12) | (1 << 10) | (1 << 4) | (1 << 1);

    var _this = {};

    var getBCHDigit = function(data) {
      var digit = 0;
      while (data != 0) {
        digit += 1;
        data >>>= 1;
      }
      return digit;
    };

    _this.getBCHTypeInfo = function(data) {
      var d = data << 10;
      while (getBCHDigit(d) - getBCHDigit(G15) >= 0) {
        d ^= (G15 << (getBCHDigit(d) - getBCHDigit(G15) ) );
      }
      return ( (data << 10) | d) ^ G15_MASK;
    };

    _this.getBCHTypeNumber = function(data) {
      var d = data << 12;
      while (getBCHDigit(d) - getBCHDigit(G18) >= 0) {
        d ^= (G18 << (getBCHDigit(d) - getBCHDigit(G18) ) );
      }
      return (data << 12) | d;
    };

    _this.getPatternPosition = function(typeNumber) {
      return PATTERN_POSITION_TABLE[typeNumber - 1];
    };

    _this.getMaskFunction = function(maskPattern) {

      switch (maskPattern) {

      case QRMaskPattern.PATTERN000 :
        return function(i, j) { return (i + j) % 2 == 0; };
      case QRMaskPattern.PATTERN001 :
        return function(i, j) { return i % 2 == 0; };
      case QRMaskPattern.PATTERN010 :
        return function(i, j) { return j % 3 == 0; };
      case QRMaskPattern.PATTERN011 :
        return function(i, j) { return (i + j) % 3 == 0; };
      case QRMaskPattern.PATTERN100 :
        return function(i, j) { return (Math.floor(i / 2) + Math.floor(j / 3) ) % 2 == 0; };
      case QRMaskPattern.PATTERN101 :
        return function(i, j) { return (i * j) % 2 + (i * j) % 3 == 0; };
      case QRMaskPattern.PATTERN110 :
        return function(i, j) { return ( (i * j) % 2 + (i * j) % 3) % 2 == 0; };
      case QRMaskPattern.PATTERN111 :
        return function(i, j) { return ( (i * j) % 3 + (i + j) % 2) % 2 == 0; };

      default :
        throw 'bad maskPattern:' + maskPattern;
      }
    };

    _this.getErrorCorrectPolynomial = function(errorCorrectLength) {
      var a = qrPolynomial([1], 0);
      for (var i = 0; i < errorCorrectLength; i += 1) {
        a = a.multiply(qrPolynomial([1, QRMath.gexp(i)], 0) );
      }
      return a;
    };

    _this.getLengthInBits = function(mode, type) {

      if (1 <= type && type < 10) {

        // 1 - 9

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 10;
        case QRMode.MODE_ALPHA_NUM : return 9;
        case QRMode.MODE_8BIT_BYTE : return 8;
        case QRMode.MODE_KANJI     : return 8;
        default :
          throw 'mode:' + mode;
        }

      } else if (type < 27) {

        // 10 - 26

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 12;
        case QRMode.MODE_ALPHA_NUM : return 11;
        case QRMode.MODE_8BIT_BYTE : return 16;
        case QRMode.MODE_KANJI     : return 10;
        default :
          throw 'mode:' + mode;
        }

      } else if (type < 41) {

        // 27 - 40

        switch(mode) {
        case QRMode.MODE_NUMBER    : return 14;
        case QRMode.MODE_ALPHA_NUM : return 13;
        case QRMode.MODE_8BIT_BYTE : return 16;
        case QRMode.MODE_KANJI     : return 12;
        default :
          throw 'mode:' + mode;
        }

      } else {
        throw 'type:' + type;
      }
    };

    _this.getLostPoint = function(qrcode) {

      var moduleCount = qrcode.getModuleCount();

      var lostPoint = 0;

      // LEVEL1

      for (var row = 0; row < moduleCount; row += 1) {
        for (var col = 0; col < moduleCount; col += 1) {

          var sameCount = 0;
          var dark = qrcode.isDark(row, col);

          for (var r = -1; r <= 1; r += 1) {

            if (row + r < 0 || moduleCount <= row + r) {
              continue;
            }

            for (var c = -1; c <= 1; c += 1) {

              if (col + c < 0 || moduleCount <= col + c) {
                continue;
              }

              if (r == 0 && c == 0) {
                continue;
              }

              if (dark == qrcode.isDark(row + r, col + c) ) {
                sameCount += 1;
              }
            }
          }

          if (sameCount > 5) {
            lostPoint += (3 + sameCount - 5);
          }
        }
      };

      // LEVEL2

      for (var row = 0; row < moduleCount - 1; row += 1) {
        for (var col = 0; col < moduleCount - 1; col += 1) {
          var count = 0;
          if (qrcode.isDark(row, col) ) count += 1;
          if (qrcode.isDark(row + 1, col) ) count += 1;
          if (qrcode.isDark(row, col + 1) ) count += 1;
          if (qrcode.isDark(row + 1, col + 1) ) count += 1;
          if (count == 0 || count == 4) {
            lostPoint += 3;
          }
        }
      }

      // LEVEL3

      for (var row = 0; row < moduleCount; row += 1) {
        for (var col = 0; col < moduleCount - 6; col += 1) {
          if (qrcode.isDark(row, col)
              && !qrcode.isDark(row, col + 1)
              &&  qrcode.isDark(row, col + 2)
              &&  qrcode.isDark(row, col + 3)
              &&  qrcode.isDark(row, col + 4)
              && !qrcode.isDark(row, col + 5)
              &&  qrcode.isDark(row, col + 6) ) {
            lostPoint += 40;
          }
        }
      }

      for (var col = 0; col < moduleCount; col += 1) {
        for (var row = 0; row < moduleCount - 6; row += 1) {
          if (qrcode.isDark(row, col)
              && !qrcode.isDark(row + 1, col)
              &&  qrcode.isDark(row + 2, col)
              &&  qrcode.isDark(row + 3, col)
              &&  qrcode.isDark(row + 4, col)
              && !qrcode.isDark(row + 5, col)
              &&  qrcode.isDark(row + 6, col) ) {
            lostPoint += 40;
          }
        }
      }

      // LEVEL4

      var darkCount = 0;

      for (var col = 0; col < moduleCount; col += 1) {
        for (var row = 0; row < moduleCount; row += 1) {
          if (qrcode.isDark(row, col) ) {
            darkCount += 1;
          }
        }
      }

      var ratio = Math.abs(100 * darkCount / moduleCount / moduleCount - 50) / 5;
      lostPoint += ratio * 10;

      return lostPoint;
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // QRMath
  //---------------------------------------------------------------------

  var QRMath = function() {

    var EXP_TABLE = new Array(256);
    var LOG_TABLE = new Array(256);

    // initialize tables
    for (var i = 0; i < 8; i += 1) {
      EXP_TABLE[i] = 1 << i;
    }
    for (var i = 8; i < 256; i += 1) {
      EXP_TABLE[i] = EXP_TABLE[i - 4]
        ^ EXP_TABLE[i - 5]
        ^ EXP_TABLE[i - 6]
        ^ EXP_TABLE[i - 8];
    }
    for (var i = 0; i < 255; i += 1) {
      LOG_TABLE[EXP_TABLE[i] ] = i;
    }

    var _this = {};

    _this.glog = function(n) {

      if (n < 1) {
        throw 'glog(' + n + ')';
      }

      return LOG_TABLE[n];
    };

    _this.gexp = function(n) {

      while (n < 0) {
        n += 255;
      }

      while (n >= 256) {
        n -= 255;
      }

      return EXP_TABLE[n];
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // qrPolynomial
  //---------------------------------------------------------------------

  function qrPolynomial(num, shift) {

    if (typeof num.length == 'undefined') {
      throw num.length + '/' + shift;
    }

    var _num = function() {
      var offset = 0;
      while (offset < num.length && num[offset] == 0) {
        offset += 1;
      }
      var _num = new Array(num.length - offset + shift);
      for (var i = 0; i < num.length - offset; i += 1) {
        _num[i] = num[i + offset];
      }
      return _num;
    }();

    var _this = {};

    _this.getAt = function(index) {
      return _num[index];
    };

    _this.getLength = function() {
      return _num.length;
    };

    _this.multiply = function(e) {

      var num = new Array(_this.getLength() + e.getLength() - 1);

      for (var i = 0; i < _this.getLength(); i += 1) {
        for (var j = 0; j < e.getLength(); j += 1) {
          num[i + j] ^= QRMath.gexp(QRMath.glog(_this.getAt(i) ) + QRMath.glog(e.getAt(j) ) );
        }
      }

      return qrPolynomial(num, 0);
    };

    _this.mod = function(e) {

      if (_this.getLength() - e.getLength() < 0) {
        return _this;
      }

      var ratio = QRMath.glog(_this.getAt(0) ) - QRMath.glog(e.getAt(0) );

      var num = new Array(_this.getLength() );
      for (var i = 0; i < _this.getLength(); i += 1) {
        num[i] = _this.getAt(i);
      }

      for (var i = 0; i < e.getLength(); i += 1) {
        num[i] ^= QRMath.gexp(QRMath.glog(e.getAt(i) ) + ratio);
      }

      // recursive call
      return qrPolynomial(num, 0).mod(e);
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // QRRSBlock
  //---------------------------------------------------------------------

  var QRRSBlock = function() {

    var RS_BLOCK_TABLE = [

      // L
      // M
      // Q
      // H

      // 1
      [1, 26, 19],
      [1, 26, 16],
      [1, 26, 13],
      [1, 26, 9],

      // 2
      [1, 44, 34],
      [1, 44, 28],
      [1, 44, 22],
      [1, 44, 16],

      // 3
      [1, 70, 55],
      [1, 70, 44],
      [2, 35, 17],
      [2, 35, 13],

      // 4
      [1, 100, 80],
      [2, 50, 32],
      [2, 50, 24],
      [4, 25, 9],

      // 5
      [1, 134, 108],
      [2, 67, 43],
      [2, 33, 15, 2, 34, 16],
      [2, 33, 11, 2, 34, 12],

      // 6
      [2, 86, 68],
      [4, 43, 27],
      [4, 43, 19],
      [4, 43, 15],

      // 7
      [2, 98, 78],
      [4, 49, 31],
      [2, 32, 14, 4, 33, 15],
      [4, 39, 13, 1, 40, 14],

      // 8
      [2, 121, 97],
      [2, 60, 38, 2, 61, 39],
      [4, 40, 18, 2, 41, 19],
      [4, 40, 14, 2, 41, 15],

      // 9
      [2, 146, 116],
      [3, 58, 36, 2, 59, 37],
      [4, 36, 16, 4, 37, 17],
      [4, 36, 12, 4, 37, 13],

      // 10
      [2, 86, 68, 2, 87, 69],
      [4, 69, 43, 1, 70, 44],
      [6, 43, 19, 2, 44, 20],
      [6, 43, 15, 2, 44, 16],

      // 11
      [4, 101, 81],
      [1, 80, 50, 4, 81, 51],
      [4, 50, 22, 4, 51, 23],
      [3, 36, 12, 8, 37, 13],

      // 12
      [2, 116, 92, 2, 117, 93],
      [6, 58, 36, 2, 59, 37],
      [4, 46, 20, 6, 47, 21],
      [7, 42, 14, 4, 43, 15],

      // 13
      [4, 133, 107],
      [8, 59, 37, 1, 60, 38],
      [8, 44, 20, 4, 45, 21],
      [12, 33, 11, 4, 34, 12],

      // 14
      [3, 145, 115, 1, 146, 116],
      [4, 64, 40, 5, 65, 41],
      [11, 36, 16, 5, 37, 17],
      [11, 36, 12, 5, 37, 13],

      // 15
      [5, 109, 87, 1, 110, 88],
      [5, 65, 41, 5, 66, 42],
      [5, 54, 24, 7, 55, 25],
      [11, 36, 12, 7, 37, 13],

      // 16
      [5, 122, 98, 1, 123, 99],
      [7, 73, 45, 3, 74, 46],
      [15, 43, 19, 2, 44, 20],
      [3, 45, 15, 13, 46, 16],

      // 17
      [1, 135, 107, 5, 136, 108],
      [10, 74, 46, 1, 75, 47],
      [1, 50, 22, 15, 51, 23],
      [2, 42, 14, 17, 43, 15],

      // 18
      [5, 150, 120, 1, 151, 121],
      [9, 69, 43, 4, 70, 44],
      [17, 50, 22, 1, 51, 23],
      [2, 42, 14, 19, 43, 15],

      // 19
      [3, 141, 113, 4, 142, 114],
      [3, 70, 44, 11, 71, 45],
      [17, 47, 21, 4, 48, 22],
      [9, 39, 13, 16, 40, 14],

      // 20
      [3, 135, 107, 5, 136, 108],
      [3, 67, 41, 13, 68, 42],
      [15, 54, 24, 5, 55, 25],
      [15, 43, 15, 10, 44, 16],

      // 21
      [4, 144, 116, 4, 145, 117],
      [17, 68, 42],
      [17, 50, 22, 6, 51, 23],
      [19, 46, 16, 6, 47, 17],

      // 22
      [2, 139, 111, 7, 140, 112],
      [17, 74, 46],
      [7, 54, 24, 16, 55, 25],
      [34, 37, 13],

      // 23
      [4, 151, 121, 5, 152, 122],
      [4, 75, 47, 14, 76, 48],
      [11, 54, 24, 14, 55, 25],
      [16, 45, 15, 14, 46, 16],

      // 24
      [6, 147, 117, 4, 148, 118],
      [6, 73, 45, 14, 74, 46],
      [11, 54, 24, 16, 55, 25],
      [30, 46, 16, 2, 47, 17],

      // 25
      [8, 132, 106, 4, 133, 107],
      [8, 75, 47, 13, 76, 48],
      [7, 54, 24, 22, 55, 25],
      [22, 45, 15, 13, 46, 16],

      // 26
      [10, 142, 114, 2, 143, 115],
      [19, 74, 46, 4, 75, 47],
      [28, 50, 22, 6, 51, 23],
      [33, 46, 16, 4, 47, 17],

      // 27
      [8, 152, 122, 4, 153, 123],
      [22, 73, 45, 3, 74, 46],
      [8, 53, 23, 26, 54, 24],
      [12, 45, 15, 28, 46, 16],

      // 28
      [3, 147, 117, 10, 148, 118],
      [3, 73, 45, 23, 74, 46],
      [4, 54, 24, 31, 55, 25],
      [11, 45, 15, 31, 46, 16],

      // 29
      [7, 146, 116, 7, 147, 117],
      [21, 73, 45, 7, 74, 46],
      [1, 53, 23, 37, 54, 24],
      [19, 45, 15, 26, 46, 16],

      // 30
      [5, 145, 115, 10, 146, 116],
      [19, 75, 47, 10, 76, 48],
      [15, 54, 24, 25, 55, 25],
      [23, 45, 15, 25, 46, 16],

      // 31
      [13, 145, 115, 3, 146, 116],
      [2, 74, 46, 29, 75, 47],
      [42, 54, 24, 1, 55, 25],
      [23, 45, 15, 28, 46, 16],

      // 32
      [17, 145, 115],
      [10, 74, 46, 23, 75, 47],
      [10, 54, 24, 35, 55, 25],
      [19, 45, 15, 35, 46, 16],

      // 33
      [17, 145, 115, 1, 146, 116],
      [14, 74, 46, 21, 75, 47],
      [29, 54, 24, 19, 55, 25],
      [11, 45, 15, 46, 46, 16],

      // 34
      [13, 145, 115, 6, 146, 116],
      [14, 74, 46, 23, 75, 47],
      [44, 54, 24, 7, 55, 25],
      [59, 46, 16, 1, 47, 17],

      // 35
      [12, 151, 121, 7, 152, 122],
      [12, 75, 47, 26, 76, 48],
      [39, 54, 24, 14, 55, 25],
      [22, 45, 15, 41, 46, 16],

      // 36
      [6, 151, 121, 14, 152, 122],
      [6, 75, 47, 34, 76, 48],
      [46, 54, 24, 10, 55, 25],
      [2, 45, 15, 64, 46, 16],

      // 37
      [17, 152, 122, 4, 153, 123],
      [29, 74, 46, 14, 75, 47],
      [49, 54, 24, 10, 55, 25],
      [24, 45, 15, 46, 46, 16],

      // 38
      [4, 152, 122, 18, 153, 123],
      [13, 74, 46, 32, 75, 47],
      [48, 54, 24, 14, 55, 25],
      [42, 45, 15, 32, 46, 16],

      // 39
      [20, 147, 117, 4, 148, 118],
      [40, 75, 47, 7, 76, 48],
      [43, 54, 24, 22, 55, 25],
      [10, 45, 15, 67, 46, 16],

      // 40
      [19, 148, 118, 6, 149, 119],
      [18, 75, 47, 31, 76, 48],
      [34, 54, 24, 34, 55, 25],
      [20, 45, 15, 61, 46, 16]
    ];

    var qrRSBlock = function(totalCount, dataCount) {
      var _this = {};
      _this.totalCount = totalCount;
      _this.dataCount = dataCount;
      return _this;
    };

    var _this = {};

    var getRsBlockTable = function(typeNumber, errorCorrectionLevel) {

      switch(errorCorrectionLevel) {
      case QRErrorCorrectionLevel.L :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 0];
      case QRErrorCorrectionLevel.M :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 1];
      case QRErrorCorrectionLevel.Q :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 2];
      case QRErrorCorrectionLevel.H :
        return RS_BLOCK_TABLE[(typeNumber - 1) * 4 + 3];
      default :
        return undefined;
      }
    };

    _this.getRSBlocks = function(typeNumber, errorCorrectionLevel) {

      var rsBlock = getRsBlockTable(typeNumber, errorCorrectionLevel);

      if (typeof rsBlock == 'undefined') {
        throw 'bad rs block @ typeNumber:' + typeNumber +
            '/errorCorrectionLevel:' + errorCorrectionLevel;
      }

      var length = rsBlock.length / 3;

      var list = [];

      for (var i = 0; i < length; i += 1) {

        var count = rsBlock[i * 3 + 0];
        var totalCount = rsBlock[i * 3 + 1];
        var dataCount = rsBlock[i * 3 + 2];

        for (var j = 0; j < count; j += 1) {
          list.push(qrRSBlock(totalCount, dataCount) );
        }
      }

      return list;
    };

    return _this;
  }();

  //---------------------------------------------------------------------
  // qrBitBuffer
  //---------------------------------------------------------------------

  var qrBitBuffer = function() {

    var _buffer = [];
    var _length = 0;

    var _this = {};

    _this.getBuffer = function() {
      return _buffer;
    };

    _this.getAt = function(index) {
      var bufIndex = Math.floor(index / 8);
      return ( (_buffer[bufIndex] >>> (7 - index % 8) ) & 1) == 1;
    };

    _this.put = function(num, length) {
      for (var i = 0; i < length; i += 1) {
        _this.putBit( ( (num >>> (length - i - 1) ) & 1) == 1);
      }
    };

    _this.getLengthInBits = function() {
      return _length;
    };

    _this.putBit = function(bit) {

      var bufIndex = Math.floor(_length / 8);
      if (_buffer.length <= bufIndex) {
        _buffer.push(0);
      }

      if (bit) {
        _buffer[bufIndex] |= (0x80 >>> (_length % 8) );
      }

      _length += 1;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrNumber
  //---------------------------------------------------------------------

  var qrNumber = function(data) {

    var _mode = QRMode.MODE_NUMBER;
    var _data = data;

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _data.length;
    };

    _this.write = function(buffer) {

      var data = _data;

      var i = 0;

      while (i + 2 < data.length) {
        buffer.put(strToNum(data.substring(i, i + 3) ), 10);
        i += 3;
      }

      if (i < data.length) {
        if (data.length - i == 1) {
          buffer.put(strToNum(data.substring(i, i + 1) ), 4);
        } else if (data.length - i == 2) {
          buffer.put(strToNum(data.substring(i, i + 2) ), 7);
        }
      }
    };

    var strToNum = function(s) {
      var num = 0;
      for (var i = 0; i < s.length; i += 1) {
        num = num * 10 + chatToNum(s.charAt(i) );
      }
      return num;
    };

    var chatToNum = function(c) {
      if ('0' <= c && c <= '9') {
        return c.charCodeAt(0) - '0'.charCodeAt(0);
      }
      throw 'illegal char :' + c;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrAlphaNum
  //---------------------------------------------------------------------

  var qrAlphaNum = function(data) {

    var _mode = QRMode.MODE_ALPHA_NUM;
    var _data = data;

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _data.length;
    };

    _this.write = function(buffer) {

      var s = _data;

      var i = 0;

      while (i + 1 < s.length) {
        buffer.put(
          getCode(s.charAt(i) ) * 45 +
          getCode(s.charAt(i + 1) ), 11);
        i += 2;
      }

      if (i < s.length) {
        buffer.put(getCode(s.charAt(i) ), 6);
      }
    };

    var getCode = function(c) {

      if ('0' <= c && c <= '9') {
        return c.charCodeAt(0) - '0'.charCodeAt(0);
      } else if ('A' <= c && c <= 'Z') {
        return c.charCodeAt(0) - 'A'.charCodeAt(0) + 10;
      } else {
        switch (c) {
        case ' ' : return 36;
        case '$' : return 37;
        case '%' : return 38;
        case '*' : return 39;
        case '+' : return 40;
        case '-' : return 41;
        case '.' : return 42;
        case '/' : return 43;
        case ':' : return 44;
        default :
          throw 'illegal char :' + c;
        }
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qr8BitByte
  //---------------------------------------------------------------------

  var qr8BitByte = function(data) {

    var _mode = QRMode.MODE_8BIT_BYTE;
    var _data = data;
    var _bytes = qrcode.stringToBytes(data);

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return _bytes.length;
    };

    _this.write = function(buffer) {
      for (var i = 0; i < _bytes.length; i += 1) {
        buffer.put(_bytes[i], 8);
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // qrKanji
  //---------------------------------------------------------------------

  var qrKanji = function(data) {

    var _mode = QRMode.MODE_KANJI;
    var _data = data;

    var stringToBytes = qrcode.stringToBytesFuncs['SJIS'];
    if (!stringToBytes) {
      throw 'sjis not supported.';
    }
    !function(c, code) {
      // self test for sjis support.
      var test = stringToBytes(c);
      if (test.length != 2 || ( (test[0] << 8) | test[1]) != code) {
        throw 'sjis not supported.';
      }
    }('\u53cb', 0x9746);

    var _bytes = stringToBytes(data);

    var _this = {};

    _this.getMode = function() {
      return _mode;
    };

    _this.getLength = function(buffer) {
      return ~~(_bytes.length / 2);
    };

    _this.write = function(buffer) {

      var data = _bytes;

      var i = 0;

      while (i + 1 < data.length) {

        var c = ( (0xff & data[i]) << 8) | (0xff & data[i + 1]);

        if (0x8140 <= c && c <= 0x9FFC) {
          c -= 0x8140;
        } else if (0xE040 <= c && c <= 0xEBBF) {
          c -= 0xC140;
        } else {
          throw 'illegal char at ' + (i + 1) + '/' + c;
        }

        c = ( (c >>> 8) & 0xff) * 0xC0 + (c & 0xff);

        buffer.put(c, 13);

        i += 2;
      }

      if (i < data.length) {
        throw 'illegal char at ' + (i + 1);
      }
    };

    return _this;
  };

  //=====================================================================
  // GIF Support etc.
  //

  //---------------------------------------------------------------------
  // byteArrayOutputStream
  //---------------------------------------------------------------------

  var byteArrayOutputStream = function() {

    var _bytes = [];

    var _this = {};

    _this.writeByte = function(b) {
      _bytes.push(b & 0xff);
    };

    _this.writeShort = function(i) {
      _this.writeByte(i);
      _this.writeByte(i >>> 8);
    };

    _this.writeBytes = function(b, off, len) {
      off = off || 0;
      len = len || b.length;
      for (var i = 0; i < len; i += 1) {
        _this.writeByte(b[i + off]);
      }
    };

    _this.writeString = function(s) {
      for (var i = 0; i < s.length; i += 1) {
        _this.writeByte(s.charCodeAt(i) );
      }
    };

    _this.toByteArray = function() {
      return _bytes;
    };

    _this.toString = function() {
      var s = '';
      s += '[';
      for (var i = 0; i < _bytes.length; i += 1) {
        if (i > 0) {
          s += ',';
        }
        s += _bytes[i];
      }
      s += ']';
      return s;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // base64EncodeOutputStream
  //---------------------------------------------------------------------

  var base64EncodeOutputStream = function() {

    var _buffer = 0;
    var _buflen = 0;
    var _length = 0;
    var _base64 = '';

    var _this = {};

    var writeEncoded = function(b) {
      _base64 += String.fromCharCode(encode(b & 0x3f) );
    };

    var encode = function(n) {
      if (n < 0) {
        // error.
      } else if (n < 26) {
        return 0x41 + n;
      } else if (n < 52) {
        return 0x61 + (n - 26);
      } else if (n < 62) {
        return 0x30 + (n - 52);
      } else if (n == 62) {
        return 0x2b;
      } else if (n == 63) {
        return 0x2f;
      }
      throw 'n:' + n;
    };

    _this.writeByte = function(n) {

      _buffer = (_buffer << 8) | (n & 0xff);
      _buflen += 8;
      _length += 1;

      while (_buflen >= 6) {
        writeEncoded(_buffer >>> (_buflen - 6) );
        _buflen -= 6;
      }
    };

    _this.flush = function() {

      if (_buflen > 0) {
        writeEncoded(_buffer << (6 - _buflen) );
        _buffer = 0;
        _buflen = 0;
      }

      if (_length % 3 != 0) {
        // padding
        var padlen = 3 - _length % 3;
        for (var i = 0; i < padlen; i += 1) {
          _base64 += '=';
        }
      }
    };

    _this.toString = function() {
      return _base64;
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // base64DecodeInputStream
  //---------------------------------------------------------------------

  var base64DecodeInputStream = function(str) {

    var _str = str;
    var _pos = 0;
    var _buffer = 0;
    var _buflen = 0;

    var _this = {};

    _this.read = function() {

      while (_buflen < 8) {

        if (_pos >= _str.length) {
          if (_buflen == 0) {
            return -1;
          }
          throw 'unexpected end of file./' + _buflen;
        }

        var c = _str.charAt(_pos);
        _pos += 1;

        if (c == '=') {
          _buflen = 0;
          return -1;
        } else if (c.match(/^\s$/) ) {
          // ignore if whitespace.
          continue;
        }

        _buffer = (_buffer << 6) | decode(c.charCodeAt(0) );
        _buflen += 6;
      }

      var n = (_buffer >>> (_buflen - 8) ) & 0xff;
      _buflen -= 8;
      return n;
    };

    var decode = function(c) {
      if (0x41 <= c && c <= 0x5a) {
        return c - 0x41;
      } else if (0x61 <= c && c <= 0x7a) {
        return c - 0x61 + 26;
      } else if (0x30 <= c && c <= 0x39) {
        return c - 0x30 + 52;
      } else if (c == 0x2b) {
        return 62;
      } else if (c == 0x2f) {
        return 63;
      } else {
        throw 'c:' + c;
      }
    };

    return _this;
  };

  //---------------------------------------------------------------------
  // gifImage (B/W)
  //---------------------------------------------------------------------

  var gifImage = function(width, height) {

    var _width = width;
    var _height = height;
    var _data = new Array(width * height);

    var _this = {};

    _this.setPixel = function(x, y, pixel) {
      _data[y * _width + x] = pixel;
    };

    _this.write = function(out) {

      //---------------------------------
      // GIF Signature

      out.writeString('GIF87a');

      //---------------------------------
      // Screen Descriptor

      out.writeShort(_width);
      out.writeShort(_height);

      out.writeByte(0x80); // 2bit
      out.writeByte(0);
      out.writeByte(0);

      //---------------------------------
      // Global Color Map

      // black
      out.writeByte(0x00);
      out.writeByte(0x00);
      out.writeByte(0x00);

      // white
      out.writeByte(0xff);
      out.writeByte(0xff);
      out.writeByte(0xff);

      //---------------------------------
      // Image Descriptor

      out.writeString(',');
      out.writeShort(0);
      out.writeShort(0);
      out.writeShort(_width);
      out.writeShort(_height);
      out.writeByte(0);

      //---------------------------------
      // Local Color Map

      //---------------------------------
      // Raster Data

      var lzwMinCodeSize = 2;
      var raster = getLZWRaster(lzwMinCodeSize);

      out.writeByte(lzwMinCodeSize);

      var offset = 0;

      while (raster.length - offset > 255) {
        out.writeByte(255);
        out.writeBytes(raster, offset, 255);
        offset += 255;
      }

      out.writeByte(raster.length - offset);
      out.writeBytes(raster, offset, raster.length - offset);
      out.writeByte(0x00);

      //---------------------------------
      // GIF Terminator
      out.writeString(';');
    };

    var bitOutputStream = function(out) {

      var _out = out;
      var _bitLength = 0;
      var _bitBuffer = 0;

      var _this = {};

      _this.write = function(data, length) {

        if ( (data >>> length) != 0) {
          throw 'length over';
        }

        while (_bitLength + length >= 8) {
          _out.writeByte(0xff & ( (data << _bitLength) | _bitBuffer) );
          length -= (8 - _bitLength);
          data >>>= (8 - _bitLength);
          _bitBuffer = 0;
          _bitLength = 0;
        }

        _bitBuffer = (data << _bitLength) | _bitBuffer;
        _bitLength = _bitLength + length;
      };

      _this.flush = function() {
        if (_bitLength > 0) {
          _out.writeByte(_bitBuffer);
        }
      };

      return _this;
    };

    var getLZWRaster = function(lzwMinCodeSize) {

      var clearCode = 1 << lzwMinCodeSize;
      var endCode = (1 << lzwMinCodeSize) + 1;
      var bitLength = lzwMinCodeSize + 1;

      // Setup LZWTable
      var table = lzwTable();

      for (var i = 0; i < clearCode; i += 1) {
        table.add(String.fromCharCode(i) );
      }
      table.add(String.fromCharCode(clearCode) );
      table.add(String.fromCharCode(endCode) );

      var byteOut = byteArrayOutputStream();
      var bitOut = bitOutputStream(byteOut);

      // clear code
      bitOut.write(clearCode, bitLength);

      var dataIndex = 0;

      var s = String.fromCharCode(_data[dataIndex]);
      dataIndex += 1;

      while (dataIndex < _data.length) {

        var c = String.fromCharCode(_data[dataIndex]);
        dataIndex += 1;

        if (table.contains(s + c) ) {

          s = s + c;

        } else {

          bitOut.write(table.indexOf(s), bitLength);

          if (table.size() < 0xfff) {

            if (table.size() == (1 << bitLength) ) {
              bitLength += 1;
            }

            table.add(s + c);
          }

          s = c;
        }
      }

      bitOut.write(table.indexOf(s), bitLength);

      // end code
      bitOut.write(endCode, bitLength);

      bitOut.flush();

      return byteOut.toByteArray();
    };

    var lzwTable = function() {

      var _map = {};
      var _size = 0;

      var _this = {};

      _this.add = function(key) {
        if (_this.contains(key) ) {
          throw 'dup key:' + key;
        }
        _map[key] = _size;
        _size += 1;
      };

      _this.size = function() {
        return _size;
      };

      _this.indexOf = function(key) {
        return _map[key];
      };

      _this.contains = function(key) {
        return typeof _map[key] != 'undefined';
      };

      return _this;
    };

    return _this;
  };

  var createDataURL = function(width, height, getPixel) {
    var gif = gifImage(width, height);
    for (var y = 0; y < height; y += 1) {
      for (var x = 0; x < width; x += 1) {
        gif.setPixel(x, y, getPixel(x, y) );
      }
    }

    var b = byteArrayOutputStream();
    gif.write(b);

    var base64 = base64EncodeOutputStream();
    var bytes = b.toByteArray();
    for (var i = 0; i < bytes.length; i += 1) {
      base64.writeByte(bytes[i]);
    }
    base64.flush();

    return 'data:image/gif;base64,' + base64;
  };

  //---------------------------------------------------------------------
  // returns qrcode function.

  return qrcode;
}();

// multibyte support
!function() {

  qrcode.stringToBytesFuncs['UTF-8'] = function(s) {
    // http://stackoverflow.com/questions/18729405/how-to-convert-utf8-string-to-byte-array
    function toUTF8Array(str) {
      var utf8 = [];
      for (var i=0; i < str.length; i++) {
        var charcode = str.charCodeAt(i);
        if (charcode < 0x80) utf8.push(charcode);
        else if (charcode < 0x800) {
          utf8.push(0xc0 | (charcode >> 6),
              0x80 | (charcode & 0x3f));
        }
        else if (charcode < 0xd800 || charcode >= 0xe000) {
          utf8.push(0xe0 | (charcode >> 12),
              0x80 | ((charcode>>6) & 0x3f),
              0x80 | (charcode & 0x3f));
        }
        // surrogate pair
        else {
          i++;
          // UTF-16 encodes 0x10000-0x10FFFF by
          // subtracting 0x10000 and splitting the
          // 20 bits of 0x0-0xFFFFF into two halves
          charcode = 0x10000 + (((charcode & 0x3ff)<<10)
            | (str.charCodeAt(i) & 0x3ff));
          utf8.push(0xf0 | (charcode >>18),
              0x80 | ((charcode>>12) & 0x3f),
              0x80 | ((charcode>>6) & 0x3f),
              0x80 | (charcode & 0x3f));
        }
      }
      return utf8;
    }
    return toUTF8Array(s);
  };

}();

(function (factory) {
  if (typeof define === 'function' && define.amd) {
      define([], factory);
  } else if (typeof exports === 'object') {
      module.exports = factory();
  }
}(function () {
    return qrcode;
}));

// FleetDispatch Server 網頁管理（說明見 docs/protocol.md「網頁管理」與 docs/admin-management.md）。
// 只使用公開的 API v1：以管理員的配對碼（第一次設定用設定碼）登入（POST /web/login），權杖由主機以 HttpOnly Cookie 保存，
// 這個程式不保存也讀不到權杖；非 GET 的請求帶 X-FleetDispatch-CSRF（docs/security-review.md）。
// 不載入任何外部資源；伺服器資料一律以 textContent 顯示。
// 1.2.0：13 個管理區塊、資料清單（搜尋、篩選、排序、分頁）、詳情與關聯、受控修改（預覽差異 → 原因 → 確認）、
// 刪除的影響預覽、用車申請的簽核、報表與 CSV、修改前後歷史與版本比較。
(() => {
  'use strict';

  const root = document.documentElement;
  const BASE = root.dataset.base || '';
  const ADMIN = root.dataset.admin || '';
  const API = BASE + '/api/v1/';
  /** 1.0–1.1 把權杖存在瀏覽器的位置：1.2.0 只用來把舊的登入換成 Cookie，之後刪除。 */
  const STORE_KEY = 'fd.admin.session';
  const CSRF_HEADER = 'X-FleetDispatch-CSRF';
  const APPLE_EPOCH = 978307200;
  const app = document.getElementById('app');

  const ROLE = { admin: '管理員', driver: '駕駛', viewer: '檢視者' };
  const ENTITY = {
    trip: '車趟', vehicle: '車輛', driver: '駕駛人', maintenance: '保養紀錄', maintenanceItem: '保養項目',
    preset: '派車預設值', tripRequest: '用車申請', part: '零件', workOrder: '工單', inspection: '巡檢',
  };
  const AUDIT_ENTITY = { history: '修改歷史', audit: '稽核紀錄', device: '裝置', pairingCode: '配對碼', server: '主機設定', report: '報表', totp: '兩步驟驗證' };
  const OPERATION = { create: '新增', update: '修改', delete: '刪除' };
  const OUTCOME = { applied: '已套用', rejected: '被拒絕', conflict: '版本衝突', ignored: '略過' };
  const SOURCE = { app: 'App', web: '網頁管理', api: 'API', cascade: '連鎖刪除' };
  /** 修改前後歷史的原因碼（App 事件被拒絕、略過時）。 */
  const REASON_CODE = {
    role: '這台裝置的角色不能修改', 'not-own-trip': '不是自己的車趟', 'not-own-inspection': '不是自己的巡檢', 'not-own-request': '不是自己的申請',
    'request-already-exists': '申請已經存在', 'create-must-be-pending': '新的申請必須是待簽核', 'approval-fields-not-allowed': '駕駛不能填簽核欄位',
    'requester-mismatch': '申請人不符', 'request-not-found': '找不到申請', 'request-not-pending': '申請已經處理過', 'status-transition-not-allowed': '不允許這個狀態變更',
    'only-admin-can-delete': '只有管理員可以刪除', 'revision-mismatch': '版本不同（期間已被修改）', stale: '比主機上的版本舊（最後寫入者勝）',
    'not-found': '主機上已經沒有這筆', 'vehicle-has-active-trips': '車輛還有出車中的車趟', 'payload-too-large': '內容太大',
    'invalid-expected-revision': '版本號格式錯誤', 'vehicle-deleted': '刪除車輛時一併刪除',
  };
  /** 操作失敗的原因（1.3.0）。 */
  const FAILURE_REASON = { invalid_code: '配對碼或設定碼錯誤', last_admin: '最後一位可以使用的管理員', role: '角色不允許', scope: '不在自己的範圍', csrf: '網頁來源驗證失敗', totp_invalid: '兩步驟驗證的驗證碼錯誤', totp_required: '還沒輸入兩步驟驗證的驗證碼' };
  const FACTOR = { totp: '兩步驟驗證', recovery: '恢復碼' };
  const VARIANT = { cloudflare: 'Cloudflare Workers＋D1', php: 'PHP', docker: 'Docker／Node' };
  const PLATFORM = { ios: 'iOS', ipados: 'iPadOS', android: 'Android', macos: 'macOS', windows: 'Windows', web: '網頁' };
  const REQUEST_STATUS = { pending: '待簽核', approved: '已核准', rejected: '已退回', cancelled: '已取消' };
  const VEHICLE_TYPE = { car: '小客車', truck: '貨車', van: '廂型車', motorcycle: '機車', bus: '巴士', scooter: '機車' };
  /** 13 個管理區塊（側欄）。 */
  const NAV = [
    ['overview', '總覽'], ['drivers', '使用者與駕駛'], ['devices', '裝置'], ['vehicles', '車輛'], ['trips', '車趟'],
    ['requests', '用車申請'], ['inspections', '巡檢與工單'], ['maintenance', '保養與零件'], ['locations', '即時位置'],
    ['reports', '報表'], ['history', '修改歷史與稽核'], ['codes', '配對碼'], ['settings', '主機設定'],
  ];
  /** 資料清單的網址 → 資料種類。 */
  const LIST_ROUTES = {
    drivers: 'driver', vehicles: 'vehicle', trips: 'trip', requests: 'tripRequest', inspections: 'inspection', workorders: 'workOrder',
    maintenance: 'maintenance', maintitems: 'maintenanceItem', parts: 'part',
  };
  const ENTITY_ROUTE = Object.fromEntries(Object.entries(LIST_ROUTES).map(([r, e]) => [e, r]));
  /** 子分頁所屬的側欄項目。 */
  const ROUTE_NAV = { workorders: 'inspections', maintitems: 'maintenance', parts: 'maintenance', audit: 'history', health: 'settings', sessions: 'settings', twostep: 'settings' };
  const ENTITY_NAV = {
    trip: 'trips', vehicle: 'vehicles', driver: 'drivers', tripRequest: 'requests', inspection: 'inspections', workOrder: 'inspections',
    maintenance: 'maintenance', maintenanceItem: 'maintenance', part: 'maintenance', preset: 'settings',
  };
  const SUBTABS = {
    inspections: [['inspections', '巡檢'], ['workorders', '工單']],
    maintenance: [['maintenance', '保養紀錄'], ['maintitems', '保養項目'], ['parts', '零件']],
    history: [['history', '修改前後歷史'], ['audit', '稽核紀錄']],
    settings: [['settings', '主機設定'], ['health', '主機健康'], ['sessions', '網頁登入'], ['twostep', '兩步驟驗證']],
  };
  /** 裝置的 App 版本相容性（1.3.0）。 */
  const COMPAT = {
    current: ['完整支援', 'ok'], limited: ['可用，不支援版本衝突', 'warn'], unsupported: ['版本太舊', 'danger'], unknown: ['未知版本', ''], web: ['網頁', ''],
  };
  /** 主機健康頁的項目（1.3.0）：標題、說明、相關畫面。 */
  const HEALTH_ISSUE = {
    'schema-mismatch': ['資料表版本與程式不一致', '請重新整理一次；仍然出現時請查看主機的日誌。'],
    'corrupt-records': ['內容損壞的資料', '這些資料無法讀取，不會送到 App。請先備份，再從最近的備份還原。'],
    'insecure-transport': ['目前的連線沒有加密（HTTP）', '同一個網路上的人可以看到登入資料與車隊資料，內部網路也一樣。請依架設文件設定 HTTPS，再改用 https:// 的網址；已經設定反向代理時，請讓它送出 X-Forwarded-Proto。'],
    'proxy-untrusted': ['沒有設定反向代理的層數', '請求經過反向代理，但主機把所有裝置當成同一個來源：一個人輸入錯誤太多次會擋住所有人。請設定 FD_TRUST_PROXY（PHP 是 trust_proxy）。'],
    'no-app-admin': ['沒有 App 是管理員', '只有瀏覽器是管理員時，登入到期或清除瀏覽器資料後就要用設定碼恢復。建議讓一台手機或平板也成為管理員。', '#codes', '建立配對碼'],
    'admin-expiring': ['所有管理員的登入都將在 3 天內到期', '請先建立管理員配對碼，或打開 App 同步一次。', '#codes', '建立配對碼'],
    'unsupported-clients': ['有裝置的 App 版本太舊', '請更新到 8.0 以上。', '#devices', '查看裝置'],
    'failed-logins': ['過去 24 小時有很多次登入或配對失敗', '如果不是自己人輸入錯誤，建議把網頁管理的網址改成不容易猜到的路徑。', '#audit?outcome=failed', '查看失敗的登入'],
    'totp-suspended': ['兩步驟驗證已暫停', '部署設定（FD_TOTP_DISABLED 或 totp_disabled）讓主機暫時不要求驗證碼。重新設定驗證器之後，請刪除這個設定。', '#twostep', '兩步驟驗證'],
    'recovery-codes-low': ['恢復碼快用完了', '請重新產生恢復碼並妥善保存。', '#twostep', '兩步驟驗證'],
    'totp-off': ['建議啟用兩步驟驗證', '啟用後，只有配對碼的人無法登入網頁管理或把裝置配對成管理員。', '#twostep', '設定'],
    'denied-requests': ['過去 24 小時有權限不足的請求', '已配對的裝置使用了角色不允許的功能。次數很多或不是自己人操作時，請解除那台裝置的配對。', '#audit?action=device%3Adenied', '查看'],
    conflicts: ['過去 24 小時的版本衝突', '兩台裝置改了同一筆資料；沒有寫入的內容保留在修改歷史。', '#history?outcome=notApplied', '查看'],
    'rejected-events': ['過去 24 小時被拒絕的修改', '通常是角色或資料範圍不允許。', '#history?outcome=notApplied', '查看'],
    'orphan-records': ['找不到車輛的紀錄', '車趟、保養、工單或巡檢的車牌已經沒有對應的車輛；資料仍然保留。'],
    'stale-devices': ['超過 14 天沒有連線的裝置', '不再使用的裝置建議解除配對。', '#devices', '查看裝置'],
  };
  const TTL_OPTIONS = [[60, '1 小時'], [1440, '1 天'], [4320, '3 天'], [10080, '7 天']];

  const state = {
    info: null, csrf: null, me: null, schema: null, vehicles: null, drivers: null,
    devices: null, codes: null, codePreset: null, showRevoked: false,
  };
  let timers = [];

  // ───────── DOM ─────────

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'value') el.value = v;
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c === undefined || c === null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }
  const clear = (el) => {
    el.replaceChildren();
    return el;
  };

  function toast(message, kind) {
    const t = h('div', { class: 'toast ' + (kind || 'error'), role: kind === 'ok' ? 'status' : 'alert' }, message);
    document.body.append(t);
    setTimeout(() => t.remove(), 6000);
  }

  function banner(kind, title, text, ...actions) {
    return h('div', { class: 'banner ' + kind, role: kind === 'error' ? 'alert' : null },
      h('strong', { text: title }), text ? h('p', { text }) : null, actions.length ? h('div', { class: 'row' }, actions) : null);
  }

  function table(headers, rows, emptyText) {
    if (rows.length === 0) return h('div', { class: 'tablewrap' }, h('p', { class: 'empty', text: emptyText }));
    return h('div', { class: 'tablewrap' },
      labelCells(h('table', null,
        h('thead', null, h('tr', null, headers.map((t) => h('th', { scope: 'col', text: t })))),
        h('tbody', null, rows))));
  }

  /**
   * 手機寬度時表格改成一筆一張卡片（admin.html 的 table.cards）：每一格記下欄位名稱，由樣式顯示在值的前面。
   * 改變 display 之後有些瀏覽器不再把它當成表格，所以明確標示角色。
   */
  function labelCells(el) {
    el.classList.add('cards');
    el.setAttribute('role', 'table');
    const heads = [...el.querySelectorAll('thead th')];
    const labels = heads.map((th) => th.textContent.replace(/[▲▼]/g, '').trim());
    heads.forEach((th) => th.setAttribute('role', 'columnheader'));
    for (const g of el.querySelectorAll('thead, tbody')) g.setAttribute('role', 'rowgroup');
    for (const tr of el.querySelectorAll('tr')) tr.setAttribute('role', 'row');
    for (const tr of el.querySelectorAll('tbody tr')) {
      [...tr.children].forEach((td, i) => {
        td.setAttribute('role', 'cell');
        if (labels[i] && !td.hasAttribute('colspan')) td.dataset.label = labels[i];
      });
    }
    return el;
  }

  function card(title, lede, ...children) {
    return h('section', { class: 'card' }, h('h2', { text: title }), lede ? h('p', { class: 'lede', text: lede }) : null, children);
  }

  function mark() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '30');
    svg.setAttribute('height', '30');
    svg.setAttribute('viewBox', '0 0 32 32');
    svg.setAttribute('aria-hidden', 'true');
    const box = document.createElementNS(ns, 'rect');
    for (const [k, v] of Object.entries({ x: 1, y: 1, width: 30, height: 30, rx: 8, fill: 'var(--accent)' })) box.setAttribute(k, String(v));
    const route = document.createElementNS(ns, 'path');
    for (const [k, v] of Object.entries({ d: 'M8 22c3-8 7-2 10-8s5-4 6-6', fill: 'none', stroke: 'var(--accent-ink)', 'stroke-width': 2.6, 'stroke-linecap': 'round' })) {
      route.setAttribute(k, String(v));
    }
    const dot = document.createElementNS(ns, 'circle');
    for (const [k, v] of Object.entries({ cx: 8, cy: 22, r: 2.6, fill: 'var(--accent-ink)' })) dot.setAttribute(k, String(v));
    svg.append(box, route, dot);
    return svg;
  }

  function brand(sub) {
    return h('div', { class: 'brand' }, mark(),
      h('div', null, h('div', { class: 'name', text: state.info ? state.info.name : 'FleetDispatch Server' }), h('div', { class: 'sub', text: sub })));
  }

  // ───────── 格式 ─────────

  const pad = (n) => String(n).padStart(2, '0');
  function fmtTime(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '—';
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtDate(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '—';
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function fmtAgo(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '—';
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 0) return fmtTime(ms);
    if (s < 60) return '剛剛';
    if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小時前`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} 天前`;
    return fmtDate(ms);
  }
  function fmtBytes(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    if (n < 1024) return `${n} B`;
    return n < 1048576 ? `${fmtNum(n / 1024, 0)} KB` : `${fmtNum(n / 1048576, 1)} MB`;
  }
  const appleMs = (s) => (typeof s === 'number' && isFinite(s) ? (s + APPLE_EPOCH) * 1000 : null);
  const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v : '—');
  const shortId = (id) => (typeof id === 'string' ? id.slice(0, 8) : '');
  const formatCode = (c) => (typeof c === 'string' && c.length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : c);
  const isActive = (d) => d.revokedAt === null && typeof d.tokenExpiresAt === 'number' && d.tokenExpiresAt > Date.now();
  /** 數字（千分位、最多 digits 位小數）。 */
  const fmtNum = (v, digits) => (typeof v === 'number' && isFinite(v) ? v.toLocaleString('zh-TW', { maximumFractionDigits: digits }) : '—');

  /** 稽核紀錄的摘要是那筆資料的 JSON（前 2,000 字）：取出容易辨認的欄位。 */
  function describe(entity, summary) {
    if (typeof summary !== 'string' || summary === '') return '—';
    let p = null;
    try {
      p = JSON.parse(summary);
    } catch {
      p = null;
    }
    if (!p || typeof p !== 'object') return summary.length > 80 ? summary.slice(0, 80) + '…' : summary;
    const pick = (...keys) => keys.map((k) => p[k]).filter((v) => typeof v === 'string' && v.trim() !== '').join('・');
    const roleText = (x) => (x && typeof x === 'object' ? [ROLE[x.role] || x.role, x.driverBinding && x.driverBinding.driverName].filter(Boolean).join('：') : '');
    const out = {
      // 管理操作（1.2.0）
      device: () => [p.name, ROLE[p.role] || p.role, PLATFORM[p.platform] || p.platform,
        p.via === 'setup' ? '以設定碼' : p.via === 'code' ? '以配對碼' : null,
        p.remember === true ? '記住瀏覽器' : p.remember === false ? '不記住瀏覽器' : null,
        p.from && p.to ? `${roleText(p.from)} → ${roleText(p.to)}` : null,
        p.driverBinding && p.driverBinding.driverName ? `綁定 ${p.driverBinding.driverName}` : null,
        typeof p.count === 'number' ? `${p.count} 個` : null, typeof p.codes === 'number' ? `刪除 ${p.codes} 組未使用的配對碼` : null,
        FACTOR[p.factor] || null, FAILURE_REASON[p.reason] || p.reason, p.route]
        .filter((v) => typeof v === 'string' && v !== '').join('・'),
      report: () => ({ trips: '車趟', maintenance: '保養', workOrders: '工單', inspections: '巡檢' })[p.kind] || p.kind || '',
      totp: () => [p.label, typeof p.count === 'number' ? `${p.count} 組恢復碼` : null, FACTOR[p.factor] || null, FAILURE_REASON[p.reason] || p.reason]
        .filter((v) => typeof v === 'string' && v !== '').join('・'),
      audit: () => (typeof p.count === 'number' ? `${fmtNum(p.count, 0)} 筆` : ''),
      pairingCode: () => [ROLE[p.role] || p.role, p.label, p.driverBinding && p.driverBinding.driverName ? `綁定 ${p.driverBinding.driverName}` : null,
        typeof p.expiresAt === 'number' ? `到 ${fmtTime(p.expiresAt)}` : null].filter((v) => typeof v === 'string' && v !== '').join('・'),
      server: () => [typeof p.from === 'string' && typeof p.to === 'string' ? `${p.from} → ${p.to}` : null,
        typeof p.from === 'number' && typeof p.to === 'number' ? `資料表版本 ${p.from} → ${p.to}` : null, p.file,
        typeof p.count === 'number' ? `${p.count} 位管理員` : null, typeof p.codes === 'number' && p.codes > 0 ? `刪除 ${p.codes} 組未使用的配對碼` : null]
        .filter((v) => typeof v === 'string' && v !== '').join('・'),
      vehicle: () => pick('plateNumber', 'brand'),
      driver: () => pick('name'),
      trip: () => pick('vehiclePlateNumber', 'driver', 'origin'),
      tripRequest: () => [p.requestedBy, REQUEST_STATUS[p.status] || p.status].filter((v) => typeof v === 'string' && v).join('・'),
      inspection: () => pick('vehiclePlateNumber', 'driverName'),
      part: () => pick('name', 'partNumber'),
      workOrder: () => pick('vehiclePlateNumber', 'title'),
      maintenance: () => pick('vehiclePlateNumber', 'itemName', 'name'),
      maintenanceItem: () => pick('vehiclePlateNumber', 'name', 'itemName'),
      preset: () => pick('plateNumber', 'name'),
    }[entity];
    return (out && out()) || '—';
  }

  function browserName() {
    const ua = navigator.userAgent || '';
    const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '瀏覽器';
    const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
    return os ? `${b}・${os}` : b;
  }

  async function copy(value) {
    try {
      await navigator.clipboard.writeText(value);
      toast('已複製', 'ok');
    } catch {
      toast('無法自動複製，請手動選取後複製。');
    }
  }

  // ───────── 1.0–1.1 的登入資料（權杖存在瀏覽器；1.2.0 換成 Cookie 後刪除） ─────────

  function stores() {
    const out = [];
    try {
      out.push(window.localStorage);
    } catch {
      /* 瀏覽器不允許時略過 */
    }
    try {
      out.push(window.sessionStorage);
    } catch {
      /* 同上 */
    }
    return out;
  }
  /** 舊的登入：權杖與是否「記住這個瀏覽器」（存在 localStorage）。 */
  function loadLegacy() {
    for (const s of stores()) {
      try {
        const v = JSON.parse(s.getItem(STORE_KEY) || 'null');
        if (v && typeof v.token === 'string' && v.token.length >= 20) return { token: v.token, remember: s === window.localStorage };
      } catch {
        /* 損壞的資料視為沒有登入 */
      }
    }
    return null;
  }
  function clearStored() {
    for (const s of stores()) {
      try {
        s.removeItem(STORE_KEY);
      } catch {
        /* 略過 */
      }
    }
  }

  // ───────── API ─────────

  class ApiFailure extends Error {
    constructor(status, code, message, retryAfter) {
      super(message);
      this.status = status;
      this.code = code;
      this.retryAfter = retryAfter;
    }
  }

  /** 呼叫 API。登入 Cookie 由瀏覽器自動帶上；`auth` 是 false 的請求（登入前）收到 401 不會結束登入。 */
  async function call(method, path, body, auth = true, extra = null, retry = true) {
    const headers = { Accept: 'application/json', ...(extra || {}) };
    if (method !== 'GET' && method !== 'HEAD') headers[CSRF_HEADER] = state.csrf || 'login';
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(API + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', credentials: 'same-origin',
      });
    } catch {
      throw new ApiFailure(0, 'network', '無法連線到主機，請檢查網路後再試一次。');
    }
    if (res.status === 204) return null;
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = data && data.error ? data.error : {};
      const failure = new ApiFailure(res.status, err.code || 'error', err.message || `主機回應錯誤（HTTP ${res.status}）`,
        Number(res.headers.get('Retry-After')) || undefined);
      failure.data = err; // 補充資料：fields（欄位錯誤）、current（版本衝突）、cascade（影響範圍改變）
      if (res.status === 401 && auth && state.me) expire();
      if (failure.code === 'reauth_required' && retry && (await verifyIdentity())) return call(method, path, body, auth, extra, false);
      throw failure;
    }
    return data;
  }

  // ───────── 啟動與登入 ─────────

  function stopTimers() {
    timers.forEach((t) => clearInterval(t));
    timers = [];
  }

  async function boot() {
    stopTimers();
    clear(app).append(h('p', { class: 'boot', text: '載入中…' }));
    try {
      state.info = await call('GET', 'info', undefined, false);
    } catch (e) {
      // PHP 版還沒有 config.php 時，改顯示安裝精靈。
      const setup = await installStatus();
      if (setup) renderInstall(setup);
      else renderFatal(e);
      return;
    }
    document.title = `${state.info.name}｜FleetDispatch Server 管理`;
    // 1.0–1.1 的登入（權杖存在瀏覽器）：換成主機保存的 Cookie，瀏覽器不再保存權杖
    const legacy = loadLegacy();
    let notice = null;
    if (legacy) {
      try {
        adopt(await call('POST', 'web/upgrade', { remember: legacy.remember }, false, { Authorization: 'Bearer ' + legacy.token }));
        clearStored();
        toast('登入方式已更新：登入資料改由主機保存（瀏覽器的程式讀不到），這個瀏覽器不再保存權杖。', 'ok');
      } catch (e) {
        if (e.status !== 401 && e.status !== 403) {
          renderFatal(e);
          return;
        }
        clearStored();
        notice = '網頁管理的登入方式已更新為更安全的方式，舊的登入已經失效，請用管理員的配對碼重新登入。';
      }
    }
    if (!state.me) {
      try {
        adopt(await call('GET', 'session', undefined, false));
      } catch (e) {
        if (e.status === 401) renderLogin(notice);
        else renderFatal(e);
        return;
      }
    }
    if (state.me.role !== 'admin') {
      renderNotAdmin();
      return;
    }
    renderConsole();
  }

  /** 登入成功（GET /session、POST /web/login、/web/upgrade 的回應）：記下這次登入與 CSRF 權杖（不含登入權杖）。 */
  function adopt(me) {
    state.me = me;
    state.csrf = me && me.web ? me.web.csrfToken : null;
  }

  function endSession(notice) {
    stopTimers();
    clearStored();
    Object.assign(state, { csrf: null, me: null, schema: null, vehicles: null, drivers: null, devices: null, codes: null });
    renderLogin(notice);
  }

  function expire() {
    endSession('登入已失效（閒置太久、超過登入期限，或已被解除配對），請用管理員的配對碼重新登入。');
  }

  function renderFatal(e) {
    const setupHint = e.code === 'server_error' && /設定/.test(e.message);
    clear(app).append(h('div', { class: 'center' }, h('div', { class: 'narrow' },
      brand('網頁管理'),
      h('h1', { text: '無法開啟網頁管理' }),
      banner('error', e.message, setupHint ? '請依主機的架設說明檢查設定，修正後重新整理這一頁。' : null),
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', text: '重試', onclick: boot })))));
  }

  // ───────── 安裝精靈（PHP 版，還沒有 config.php 時） ─────────

  async function installStatus() {
    try {
      // 附上假的權杖，讓主機回報 Authorization 標頭能不能傳到 PHP。
      const s = await call('GET', 'install', undefined, false, { Authorization: 'Bearer fd-install-header-check-000000000000' });
      return s && s.installed === false ? s : null;
    } catch {
      return null;
    }
  }

  function field(id, label, control, hint) {
    return h('div', { class: 'field' }, h('label', { for: id, text: label }), control, hint ? h('span', { class: 'hint', text: hint }) : null);
  }

  function copyButton(value, label) {
    return h('button', { class: 'btn ghost small', type: 'button', text: label || '複製', onclick: () => copy(value) });
  }

  function installError(e) {
    if (e.code === 'rate_limited') return `嘗試太多次，請 ${Math.ceil((e.retryAfter || 900) / 60)} 分鐘後再試。`;
    return e.message;
  }

  function renderInstall(s) {
    stopTimers();
    const row = (ok, title, detail, level) => h('li', null,
      h('span', { class: 'chip ' + (ok ? 'ok' : level || 'warn'), text: ok ? '正常' : level === 'danger' ? '需要處理' : '注意' }),
      h('div', null, h('div', { text: title }), !ok && detail ? h('div', { class: 'muted', text: detail }) : null));
    const drivers = [s.drivers.mysql ? 'MySQL／MariaDB' : null, s.drivers.sqlite ? 'SQLite' : null].filter(Boolean);
    const checks = h('ul', { class: 'checks' },
      row(true, `PHP ${s.phpVersion}`),
      row(drivers.length > 0, '資料庫擴充功能：' + (drivers.join('、') || '沒有'), '請在主機控制台的 PHP 設定啟用 pdo_mysql（或 pdo_sqlite）後重新整理這一頁。', 'danger'),
      row(s.rewrite, '網址改寫', '網址改寫沒有作用：App 的主機網址要加上 /index.php；或請主機商啟用 mod_rewrite 並允許 .htaccess。'),
      row(s.authorization, '權杖標頭（Authorization）', 'PHP 收不到 Authorization 標頭，App 配對後會一直被要求重新配對。請照架設說明「疑難排解」的「一直回 401」修正。', 'danger'),
      row(s.https, 'HTTPS', '目前不是用 HTTPS 開啟。App 只接受 HTTPS（區域網路位址除外），請先在主機控制台啟用 SSL 憑證。'),
      row(s.writable, '程式資料夾可以寫入', '程式資料夾不能讓 PHP 寫入，無法使用安裝精靈：請把資料夾權限改成 PHP 可以寫入後重新整理，或依架設說明手動建立 config.php。', 'danger'));

    const page = h('div', { class: 'narrow wide' },
      brand('安裝'),
      h('h1', { text: '安裝 FleetDispatch Server' }),
      h('p', { text: '這台主機還沒有設定。照下面的步驟完成安裝；完成後這個安裝畫面就會消失。' }),
      card('1. 主機環境', null, checks));

    if (!s.installable) {
      page.append(banner('error', '設定檔的位置由環境變數 FD_PHP_CONFIG 指定', '請依架設說明手動建立設定檔。'));
      clear(app).append(h('div', { class: 'center' }, page));
      return;
    }
    if (drivers.length === 0 || !s.keyFile) {
      page.append(h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', text: '重新檢查', onclick: boot })));
      clear(app).append(h('div', { class: 'center' }, page));
      return;
    }

    const input = (id, value, extra) => h('input', { type: 'text', id, value, spellcheck: 'false', autocomplete: 'off', ...(extra || {}) });
    const key = input('install-key', '', { class: 'code', placeholder: 'XXXX-XXXX-XXXX', maxlength: '20', autocapitalize: 'characters' });
    const driver = h('select', { id: 'db-driver' },
      s.drivers.mysql ? h('option', { value: 'mysql', text: 'MySQL／MariaDB（建議）' }) : null,
      s.drivers.sqlite ? h('option', { value: 'sqlite', text: 'SQLite（測試或很小的車隊）' }) : null);
    const host = input('db-host', 'localhost');
    const port = input('db-port', '3306', { inputmode: 'numeric', maxlength: '5' });
    const dbName = input('db-name', '', { placeholder: '例如 帳號_fleet', maxlength: '64' });
    const user = input('db-user', '', { maxlength: '80' });
    const pass = h('input', { type: 'password', id: 'db-pass', autocomplete: 'new-password', maxlength: '200' });
    const serverName = input('server-name', 'FleetDispatch Server', { maxlength: '100' });
    const mysqlFields = h('div', { class: 'grid2' },
      field('db-host', '資料庫主機', host, '虛擬主機通常是 localhost'),
      field('db-port', '連接埠', port, 'MySQL 通常是 3306'),
      field('db-name', '資料庫名稱', dbName, '在主機控制台建立的資料庫'),
      field('db-user', '使用者', user, '有這個資料庫全部權限的使用者'),
      field('db-pass', '密碼', pass));
    const sqliteNote = h('p', { class: 'muted', text: 'SQLite 的資料庫檔案會放在程式資料夾的 data/，不需要另外建立資料庫。正式使用、多台裝置同時同步時建議用 MySQL。' });
    const sync = () => {
      mysqlFields.hidden = driver.value !== 'mysql';
      sqliteNote.hidden = driver.value === 'mysql';
    };
    driver.addEventListener('change', sync);
    sync();
    const body = () => ({
      installKey: key.value.trim(), driver: driver.value, host: host.value.trim(), port: port.value.trim(), name: dbName.value.trim(),
      user: user.value.trim(), password: pass.value, serverName: serverName.value.trim(),
    });

    const testResult = h('div');
    const testBtn = h('button', { class: 'btn ghost', type: 'button', text: '測試連線' });
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      try {
        const r = await call('POST', 'install/test', body(), false);
        clear(testResult).append(banner(r.warning ? 'warn' : 'info', `可以連線：${r.version}`, r.warning));
      } catch (e) {
        clear(testResult).append(banner('error', installError(e)));
      }
      testBtn.disabled = false;
    });
    const result = h('div');
    const installBtn = h('button', { class: 'btn', type: 'submit', text: '完成安裝' });
    const form = h('form', { class: 'stack', novalidate: true },
      card('2. 安裝金鑰', `為了確認是能管理這台主機的人在安裝，請用主機控制台的檔案管理員打開程式資料夾裡的 ${s.keyFile}（和 config.sample.php 在同一個資料夾），把「安裝金鑰」那一行的金鑰貼到這裡。安裝完成後這個檔案會自動刪除。`,
        field('install-key', '安裝金鑰', key)),
      card('3. 資料庫', '先在主機控制台建立資料庫與使用者（MySQL），再填入這裡。', field('db-driver', '資料庫類型', driver), mysqlFields, sqliteNote,
        h('div', { class: 'row' }, testBtn), testResult),
      card('4. 主機名稱', null, field('server-name', '名稱', serverName, 'App 的配對主機頁與網頁管理會顯示這個名稱，之後可以修改。')),
      h('div', { class: 'row' }, installBtn),
      result);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      installBtn.disabled = true;
      clear(result);
      try {
        const r = await call('POST', 'install', body(), false);
        renderInstalled(r);
        return;
      } catch (e) {
        clear(result).append(banner('error', installError(e),
          e.code === 'already_installed' ? '如果不是你完成的安裝，請用檔案管理員刪除程式資料夾裡的 config.php，再重新整理這一頁。' : null));
      }
      installBtn.disabled = false;
    });
    page.append(form);
    clear(app).append(h('div', { class: 'center' }, page));
  }

  function renderInstalled(r) {
    const hostUrl = location.origin + BASE;
    const adminUrl = hostUrl + r.adminPath;
    const go = h('button', { class: 'btn', type: 'button', text: '以這個瀏覽器成為第一位管理員' });
    const status = h('div');
    go.addEventListener('click', async () => {
      go.disabled = true;
      try {
        const deviceName = '網頁管理（' + browserName() + '）';
        await call('POST', 'web/login', { code: r.setupToken, deviceName, remember: true }, false);
        location.assign(adminUrl);
      } catch (e) {
        go.disabled = false;
        clear(status).append(banner('error', e.message));
      }
    });
    const keep = card('請保存這些資料', '存在密碼管理器等安全的地方。設定碼只在這裡顯示，管理員的裝置遺失時要用它恢復；網頁管理的網址不會出現在首頁。',
      h('dl', { class: 'facts' },
        h('dt', { text: '設定碼' }), h('dd', null, h('span', { class: 'mono', text: r.setupToken }), ' ', copyButton(r.setupToken)),
        h('dt', { text: '網頁管理' }), h('dd', null, h('span', { class: 'mono', text: adminUrl }), ' ', copyButton(adminUrl)),
        h('dt', { text: 'App 輸入的主機網址' }), h('dd', null, h('span', { class: 'mono', text: hostUrl }), ' ', copyButton(hostUrl))));
    const next = card('下一步', '這個瀏覽器可以直接成為第一位管理員（之後在網頁管理建立配對碼給每一台 App）；也可以改在 App 用設定碼連線。',
      h('div', { class: 'row' }, go), status);
    const page = h('div', { class: 'narrow wide' }, brand('安裝'));
    if (r.written) {
      page.append(h('h1', { text: '安裝完成' }), banner('info', '已建立設定檔 config.php 與資料表', `資料庫：${r.database}`), keep, next);
    } else {
      go.disabled = true;
      const check = h('button', { class: 'btn ghost', type: 'button', text: '我已建立設定檔' });
      check.addEventListener('click', async () => {
        try {
          await call('GET', 'info', undefined, false);
          go.disabled = false;
          clear(status).append(banner('info', '已讀到設定檔，可以繼續。'));
        } catch (e) {
          clear(status).append(banner('error', '還讀不到設定檔', e.message));
        }
      });
      page.append(h('h1', { text: '還差一步：建立設定檔' }),
        banner('warn', '程式資料夾不能寫入，請自己建立 config.php', `資料表已經建立（${r.database}）。`),
        card('建立 config.php', '用主機控制台的檔案管理員，在 config.sample.php 所在的資料夾建立 config.php，貼上下面的內容並儲存（權限設為 600），再按「我已建立設定檔」。',
          h('pre', { class: 'config', text: r.config }),
          h('div', { class: 'row' }, copyButton(r.config, '複製設定檔內容'), check)),
        keep, next);
    }
    clear(app).append(h('div', { class: 'center' }, page));
    window.scrollTo(0, 0);
  }

  const SETUP_SOURCE = {
    cloudflare: '部署時以 npx wrangler secret put FD_SETUP_TOKEN 設定的值（Cloudflare 主控台的 Worker ›「設定」›「變數與機密」也看得到名稱）。',
    docker: '環境變數 FD_SETUP_TOKEN；沒有設定時主機自動產生，以 docker compose exec fleetdispatch node docker/src/admin-tools.ts setup-token 查看。',
    php: 'config.php 裡的 setup_token。',
  };

  function renderLogin(notice) {
    stopTimers();
    const info = state.info;
    const setup = info.setupRequired;
    if (setup && !info.setupConfigured) {
      clear(app).append(h('div', { class: 'center' }, h('div', { class: 'narrow' },
        brand('網頁管理'),
        h('h1', { text: '還不能建立管理員' }),
        h('p', { text: '這台主機目前沒有可以使用的管理員，也還沒有設定「設定碼」，所以目前沒有人可以登入。' }),
        h('ol', { class: 'steps' },
          h('li', { text: info.variant === 'php' ? '在 config.php 填入 setup_token（至少 16 個字元）。'
            : info.variant === 'cloudflare' ? '執行 npx wrangler secret put FD_SETUP_TOKEN 設定一組至少 16 個字元的設定碼。'
              : '設定環境變數 FD_SETUP_TOKEN（至少 16 個字元），或刪除這個設定讓主機自動產生。' }),
          h('li', { text: '重新整理這一頁，用設定碼建立第一位管理員。' })),
        h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', text: '重新整理', onclick: boot })))));
      return;
    }

    const codeInput = h('input', {
      type: setup ? 'password' : 'text', id: 'login-code', class: setup ? null : 'code', required: true, spellcheck: 'false',
      autocomplete: setup ? 'off' : 'one-time-code', autocapitalize: setup ? 'off' : 'characters', maxlength: setup ? '200' : '12',
      placeholder: setup ? '' : 'XXXX-XXXX',
    });
    const nameInput = h('input', { type: 'text', id: 'login-name', maxlength: '100', required: true, value: '網頁管理（' + browserName() + '）' });
    const remember = h('input', { type: 'checkbox', id: 'login-remember' });
    const submit = h('button', { class: 'btn', type: 'submit', text: setup ? '建立管理員' : '登入' });
    const status = h('div', { 'aria-live': 'polite' });
    // 主機啟用兩步驟驗證時，第一次送出後才顯示（配對碼還沒有用掉）
    const second = codeField('login-totp');
    second.node.hidden = true;

    const form = h('form', { class: 'stack', novalidate: true },
      h('div', { class: 'field' },
        h('label', { for: 'login-code', text: setup ? '設定碼' : '配對碼' }),
        codeInput,
        h('span', { class: 'hint', text: setup ? SETUP_SOURCE[info.variant] || '部署時設定的設定碼。'
          : '請管理員在 App 的「管理主機」或這個網頁的「配對碼」建立角色為「管理員」的配對碼（只能使用一次）。' })),
      h('div', { class: 'field' },
        h('label', { for: 'login-name', text: '這個瀏覽器的名稱' }),
        nameInput,
        h('span', { class: 'hint', text: '會出現在裝置清單，方便辨認。' })),
      setup
        ? h('p', { class: 'muted', text: '這個瀏覽器會記住登入（90 天內有效，30 天沒有使用需要重新登入）。建立後請在「配對碼」建立管理員配對碼，讓手機或平板的 App 也成為管理員。' })
        : h('label', { class: 'check', for: 'login-remember' }, remember,
          h('span', null, '記住這個瀏覽器', h('br'),
            h('span', { class: 'muted', text: '勾選：90 天內有效，30 天沒有使用需要重新登入。不勾選：關閉瀏覽器、閒置 2 小時或登入 12 小時後需要重新登入。公用電腦請不要勾選，用完請登出。' }))),
      second.node,
      status,
      h('div', { class: 'row' }, submit));

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const raw = codeInput.value.trim();
      const deviceName = nameInput.value.trim();
      if (!raw || !deviceName) {
        clear(status).append(banner('error', setup ? '請輸入設定碼與名稱。' : '請輸入配對碼與名稱。'));
        return;
      }
      submit.disabled = true;
      clear(status);
      try {
        adopt(await call('POST', 'web/login', { code: setup ? raw : raw.toUpperCase(), deviceName, remember: setup || remember.checked, ...(second.node.hidden ? {} : second.body() || {}) }, false));
        await boot();
      } catch (e) {
        submit.disabled = false;
        if (e.code === 'totp_required' || e.code === 'totp_invalid') {
          const asked = !second.node.hidden;
          second.node.hidden = false;
          second.input.value = '';
          clear(status).append(asked ? banner('error', e.message) : banner('info', '請輸入驗證碼', '這台主機已啟用兩步驟驗證。'));
          second.input.focus();
          return;
        }
        const msg = e.code === 'rate_limited' && !second.node.hidden ? codeError(e) : e.code === 'rate_limited'
          ? `嘗試太多次，請 ${Math.ceil((e.retryAfter || 900) / 60)} 分鐘後再試。`
          : e.code === 'invalid_code' ? (setup ? '設定碼不正確。' : '配對碼錯誤、已使用或已過期。')
            : e.code === 'admin_only' ? '這不是「管理員」的配對碼：網頁管理只能用管理員配對碼登入（這組配對碼沒有被用掉，仍可在 App 使用）。'
              : e.message;
        clear(status).append(banner('error', msg));
        codeInput.focus();
      }
    });

    clear(app).append(h('div', { class: 'center' }, h('div', { class: 'narrow' },
      brand('網頁管理'),
      h('h1', { text: setup ? '建立管理員' : '登入網頁管理' }),
      setup ? h('p', { text: '這台主機目前沒有可以使用的管理員（第一次設定，或所有管理員的登入都已失效）。輸入部署時設定的設定碼，這個瀏覽器就會成為管理員；之後有可以使用的管理員時，設定碼就不能用來登入。' }) : null,
      notice ? banner('info', notice) : null,
      h('section', { class: 'card' }, form))));
    codeInput.focus();
  }

  function renderNotAdmin() {
    clear(app).append(h('div', { class: 'center' }, h('div', { class: 'narrow' },
      brand('網頁管理'),
      h('h1', { text: '只有管理員可以使用網頁管理' }),
      h('p', { text: `這個瀏覽器以「${ROLE[state.me.role] || state.me.role}」的身分配對。請登出後改用管理員的配對碼登入。` }),
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', text: '登出', onclick: logout })))));
  }

  async function logout() {
    if (!window.confirm('要登出並解除這個瀏覽器的配對嗎？之後要再登入，需要新的管理員配對碼。')) return;
    try {
      await call('POST', 'unpair', undefined, false);
    } catch (e) {
      if (e.code === 'last_admin') {
        toast('目前沒有其他可以使用的管理員，不能登出。請先在「配對碼」建立管理員配對碼，讓另一台裝置成為管理員。');
        return;
      }
      if (e.status !== 401) {
        toast(e.message);
        return;
      }
    }
    endSession('已登出，這個瀏覽器的配對已解除。');
  }

  // ───────── 管理介面：外殼與路由 ─────────
  // 網址的 # 之後是畫面：#trips、#trips?plate=ABC-1234、#r/trip/<UUID>（詳情）。重新整理或分享網址會回到同一個畫面。

  function parseHash() {
    const raw = location.hash.slice(1);
    const i = raw.indexOf('?');
    const path = i >= 0 ? raw.slice(0, i) : raw;
    const query = new URLSearchParams(i >= 0 ? raw.slice(i + 1) : '');
    const parts = path.split('/').filter(Boolean).map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
    return { parts, query };
  }

  function hashFor(route, query) {
    const q = query ? query.toString() : '';
    return '#' + route + (q ? '?' + q : '');
  }

  function navigate(hash) {
    if (location.hash === hash) renderRoute();
    else location.hash = hash;
  }

  window.addEventListener('hashchange', () => {
    if (state.me && state.me.role === 'admin' && document.getElementById('panel')) renderRoute();
  });

  function renderConsole() {
    stopTimers();
    const nav = h('nav', { class: 'side', 'aria-label': '管理功能' },
      NAV.map(([id, label]) => h('a', { href: '#' + id, id: 'nav-' + id }, label, id === 'requests' ? h('span', { class: 'badge', id: 'pending-badge', hidden: true }) : null)));
    const skip = h('a', { class: 'skip btn', href: '#panel', text: '跳到內容', onclick: (ev) => { ev.preventDefault(); document.getElementById('panel').focus(); } });
    clear(app).append(h('div', { class: 'shell' }, skip,
      h('header', { class: 'top' },
        brand(`網頁管理・${VARIANT[state.info.variant] || state.info.variant}`),
        h('div', { class: 'who' },
          h('span', { class: 'me', text: `${state.me.deviceName}（${ROLE[state.me.role]}）` }),
          h('button', { class: 'btn ghost small', type: 'button', text: '登出', onclick: logout }))),
      h('div', { class: 'layout' }, nav, h('main', { id: 'panel', tabindex: '-1' }))));
    if (!location.hash || location.hash === '#') history.replaceState(null, '', '#overview');
    renderRoute();
  }

  /** 側欄「用車申請」的待簽核數。 */
  async function refreshPendingBadge() {
    try {
      const r = await call('GET', 'admin/records?entity=tripRequest&status=pending&limit=1');
      const b = document.getElementById('pending-badge');
      if (b) {
        b.textContent = String(r.total);
        b.hidden = r.total === 0;
        b.setAttribute('aria-label', `${r.total} 筆待簽核`);
      }
    } catch {
      /* 徽章只是提示 */
    }
  }

  async function renderRoute() {
    stopTimers();
    closeDialog();
    for (const dlg of askDialogs) dlg.close();
    refreshPendingBadge();
    const { parts, query } = parseHash();
    let route = parts[0] || 'overview';
    let navId;
    let run;
    if (route === 'r' && parts.length === 3 && ENTITY[parts[1]]) {
      navId = ENTITY_NAV[parts[1]] || 'overview';
      run = (panel) => detailView(panel, parts[1], parts[2]);
    } else if (LIST_ROUTES[route]) {
      navId = ROUTE_NAV[route] || route;
      run = (panel) => listView(panel, route, LIST_ROUTES[route], query);
    } else if (VIEWS[route]) {
      navId = ROUTE_NAV[route] || route;
      run = (panel) => VIEWS[route](panel, query);
    } else {
      route = 'overview';
      navId = 'overview';
      run = (panel) => VIEWS.overview(panel, query);
    }
    for (const [id] of NAV) {
      const a = document.getElementById('nav-' + id);
      if (!a) continue;
      if (id === navId) {
        a.setAttribute('aria-current', 'page');
        // 窄螢幕的導覽可以橫向捲動：把目前的項目移到中間
        const n = a.parentElement;
        n.scrollLeft += a.getBoundingClientRect().left - n.getBoundingClientRect().left - (n.clientWidth - a.offsetWidth) / 2;
      } else a.removeAttribute('aria-current');
    }
    const shown = document.getElementById('panel');
    if (!shown) return;
    // 每次換畫面都用新的容器：較慢的上一個畫面完成時只會寫到已經移除的容器，不會蓋掉現在的畫面
    const panel = h('main', { id: 'panel', tabindex: '-1' });
    shown.replaceWith(panel);
    clear(panel).append(h('p', { class: 'skeleton', role: 'status', text: '載入中…' }));
    try {
      await ensureSchema();
      await run(panel);
      if (parts[0] === 'r' && panel.isConnected) panel.focus({ preventScroll: true });
    } catch (e) {
      if (e && e.status === 401) return;
      clear(panel).append(banner('error', '載入失敗', e && e.message ? e.message : String(e),
        h('button', { class: 'btn small', type: 'button', text: '重試', onclick: renderRoute })));
    }
  }

  // ───────── 共用的資料 ─────────

  async function ensureSchema() {
    if (!state.schema) state.schema = await call('GET', 'admin/schema');
    return state.schema;
  }

  async function allRecords(entity, sort) {
    const out = [];
    for (let offset = 0; offset < 5000; offset += 200) {
      const r = await call('GET', `admin/records?entity=${entity}&limit=200&offset=${offset}${sort ? '&sort=' + sort + '&order=asc' : ''}`);
      out.push(...r.records);
      if (out.length >= r.total || r.records.length === 0) break;
    }
    return out;
  }

  async function ensureVehicles(force) {
    if (!state.vehicles || force) state.vehicles = await allRecords('vehicle', 'plate');
    return state.vehicles;
  }

  async function ensureDrivers(force) {
    if (!state.drivers || force) state.drivers = await allRecords('driver', 'name');
    return state.drivers;
  }

  async function ensureDevices(force) {
    if (!state.devices || force) state.devices = (await call('GET', 'admin/devices')).devices;
    return state.devices;
  }

  const vehicleByPlate = (plate) => (state.vehicles || []).find((v) => v.payload && v.payload.plateNumber === plate) || null;
  const driverById = (id) => (state.drivers || []).find((d) => d.id === String(id || '').toUpperCase()) || null;
  const deviceById = (id) => (state.devices || []).find((d) => d.deviceId === String(id || '').toUpperCase()) || null;

  function invalidate() {
    state.vehicles = null;
    state.drivers = null;
    state.devices = null;
  }

  // ───────── 欄位的顯示 ─────────

  const fieldsOf = (entity) => state.schema.entities[entity].fields;
  const fieldOf = (entity, key) => fieldsOf(entity).find((f) => f.key === key) || null;
  const statusLabel = (entity, value) => (state.schema.entities[entity].statuses || {})[value] || value;

  /** 資料的標題（規格的 title 欄位）。 */
  function titleOf(entity, p) {
    if (!p) return '（已刪除）';
    const parts = state.schema.entities[entity].title.map((k) => p[k]).filter((v) => typeof v === 'string' && v.trim() !== '');
    return parts.join('・') || ENTITY[entity];
  }

  function enumLabel(f, v) {
    const hit = (f.values || []).find(([value]) => value === v);
    return hit ? hit[1] : v === '' || v === undefined || v === null ? '—' : String(v);
  }

  /** 欄位值的顯示（文字或節點）。 */
  function fieldValue(entity, f, v) {
    if (entity === 'trip' && f.key === 'isCompleted') return v === true ? '已回車' : '出車中';
    if (v === undefined || v === null || v === '') return f.type === 'enum' ? enumLabel(f, v) : '—';
    switch (f.type) {
      case 'time':
        return fmtTime(appleMs(v));
      case 'date':
        return fmtDate(appleMs(v));
      case 'bool':
        return v === true ? '是' : '否';
      case 'list':
        return Array.isArray(v) && v.length ? v.filter((x) => typeof x === 'string').join('、') : '—';
      case 'enum':
        return enumLabel(f, v);
      case 'number':
      case 'integer':
        return typeof v === 'number' ? fmtNum(v, 2) + (f.unit ? ' ' + f.unit : '') : String(v);
      case 'plate': {
        const veh = vehicleByPlate(v);
        return veh ? recordLink('vehicle', veh.id, v) : String(v);
      }
      case 'driverRef': {
        const d = driverById(v);
        return d ? recordLink('driver', d.id, d.payload ? d.payload.name : v) : shortId(v);
      }
      case 'tripRef':
        return recordLink('trip', String(v).toUpperCase(), '查看車趟');
      case 'deviceRef': {
        const d = deviceById(v);
        return d ? `${d.name}（${ROLE[d.role] || d.role}）` : shortId(v);
      }
      case 'workOrderLines':
        return linesTable(v, ['類別', '項目', '數量', '單價', '小計'], (l) => [
          l.kind === 'part' ? '零件' : '工資', text(l.detail), fmtNum(num(l.quantity, 1), 2), fmtNum(num(l.unitCost, 0), 2),
          fmtNum(num(l.quantity, 1) * num(l.unitCost, 0), 2)]);
      case 'inspectionLines':
        return linesTable(v, ['項目', '結果', '嚴重度', '說明'], (l) => [
          text(l.item), l.status === 'defect' ? '缺陷' : l.status === 'na' ? '免檢' : '正常',
          l.severity === 'major' ? '嚴重' : l.severity === 'minor' ? '輕微' : '—', text(l.comment)]);
      case 'image':
        return typeof v === 'string' && /^[A-Za-z0-9+/=]+$/.test(v) && v.length < 2000000
          ? h('img', { src: 'data:image/png;base64,' + v, alt: f.label, style: 'max-width:160px;max-height:80px' }) : '—';
      default:
        return typeof v === 'string' ? v : JSON.stringify(v);
    }
  }

  const num = (v, fallback) => (typeof v === 'number' && isFinite(v) ? v : fallback);

  function linesTable(lines, headers, row) {
    if (!Array.isArray(lines) || lines.length === 0) return '—';
    return table(headers, lines.filter((l) => l && typeof l === 'object').map((l) => h('tr', null, row(l).map((c) => h('td', { text: c })))), '—');
  }

  function recordLink(entity, id, label) {
    return h('a', { href: `#r/${entity}/${encodeURIComponent(id)}`, class: 'rowlink', text: label });
  }

  const tripDistance = (p) => (p && p.isCompleted === true && typeof p.odometerEnd === 'number' && typeof p.odometerStart === 'number'
    ? Math.max(0, p.odometerEnd - p.odometerStart) : null);
  const tripCost = (p) => num(p.fuelCost, 0) + num(p.tollCost, 0) + num(p.parkingCost, 0);
  const workOrderCost = (p) => (Array.isArray(p.lines) ? p.lines : []).reduce((s, l) => s + (l && typeof l === 'object' ? num(l.quantity, 1) * num(l.unitCost, 0) : 0), 0);
  const routeText = (p) => {
    const dest = Array.isArray(p.destinations) ? p.destinations.filter((x) => typeof x === 'string' && x) : [];
    return [text(p.origin), dest.join('、') || '—'].join(' → ');
  };

  function statusChip(entity, p) {
    if (!p) return h('span', { class: 'chip', text: '已刪除' });
    switch (entity) {
      case 'trip':
        return p.isCompleted ? h('span', { class: 'chip', text: '已回車' }) : h('span', { class: 'chip ok', text: '出車中' });
      case 'tripRequest':
        return h('span', { class: 'chip' + (p.status === 'pending' ? ' warn' : p.status === 'approved' ? ' ok' : ''), text: statusLabel(entity, p.status) });
      case 'workOrder':
        return h('span', { class: 'chip' + (p.status === 'completed' ? ' ok' : p.status === 'cancelled' ? '' : ' warn'), text: statusLabel(entity, p.status) });
      case 'inspection':
        return h('span', { class: 'chip' + (p.overallResult === 'pass' ? ' ok' : ' danger'), text: statusLabel(entity, p.overallResult) });
      case 'part':
        return p.reorderThreshold > 0 && p.stockQuantity <= p.reorderThreshold ? h('span', { class: 'chip warn', text: '低於安全庫存' }) : null;
      default:
        return null;
    }
  }

  /** 到期日的提示（逾期、30 天內）。 */
  function dueChip(apple) {
    const ms = appleMs(apple);
    if (ms === null) return '—';
    const days = Math.floor((ms - Date.now()) / 86400000);
    const label = fmtDate(ms);
    if (days < 0) return h('span', { class: 'chip danger', text: `${label}（逾期）` });
    if (days <= 30) return h('span', { class: 'chip warn', text: `${label}（${days} 天內）` });
    return label;
  }

  // ───────── 資料清單 ─────────

  /** 各種類的清單欄位：label、排序鍵（規格的 sorts）、儲存格。 */
  const COLUMNS = {
    trip: [
      { label: '出車時間', sort: 'time', cls: 'num', cell: (p) => fmtTime(appleMs(p.startTime)) },
      { label: '車牌', sort: 'plate', cls: 'nowrap', cell: (p) => text(p.vehiclePlateNumber) },
      { label: '駕駛', sort: 'driver', cls: 'nowrap', cell: (p) => text(p.driver) },
      { label: '起點 → 目的地', cls: 'clip opt', cell: routeText },
      { label: '任務', cls: 'clip opt', cell: (p) => text(p.mission) },
      { label: '里程', sort: 'distance', cls: 'num', cell: (p) => (tripDistance(p) === null ? '—' : fmtNum(tripDistance(p), 1) + ' km') },
      { label: '費用', sort: 'cost', cls: 'num opt', cell: (p) => fmtNum(tripCost(p), 0) },
      { label: '狀態', cell: (p) => statusChip('trip', p) },
    ],
    vehicle: [
      { label: '車牌', sort: 'plate', cls: 'nowrap', cell: (p) => text(p.plateNumber) },
      { label: '廠牌', sort: 'brand', cell: (p) => [text(p.brand), p.modelYear ? String(p.modelYear) : ''].filter((x) => x && x !== '—').join(' ') || '—' },
      { label: '車種・動力', cls: 'opt', cell: (p) => `${enumLabel(fieldOf('vehicle', 'vehicleType'), p.vehicleType)}・${enumLabel(fieldOf('vehicle', 'fuelType'), p.fuelType)}` },
      { label: '保管人', cls: 'opt', cell: (p) => text(p.custodian) },
      { label: '驗車到期', cell: (p) => dueChip(p.inspectionDueDate) },
      { label: '強制險到期', cls: 'opt', cell: (p) => dueChip(p.compulsoryInsuranceDueDate) },
    ],
    driver: [
      { label: '姓名', sort: 'name', cell: (p) => text(p.name) },
      { label: '電話', cls: 'num', cell: (p) => text(p.phoneNumber) },
      { label: '駕照號碼', cls: 'num opt', cell: (p) => text(p.licenseNumber) },
      { label: '駕照到期', sort: 'license', cell: (p) => dueChip(p.licenseExpiryDate) },
    ],
    tripRequest: [
      { label: '申請時間', sort: 'requested', cls: 'num', cell: (p) => fmtTime(appleMs(p.requestedAt)) },
      { label: '申請人', cls: 'nowrap', cell: (p) => text(p.requestedBy) },
      { label: '預計出發', sort: 'time', cls: 'num', cell: (p) => fmtTime(appleMs(p.plannedStartTime)) },
      { label: '車牌', cls: 'nowrap', cell: (p) => text(p.vehiclePlateNumber) },
      { label: '目的地', cls: 'clip opt', cell: routeText },
      { label: '狀態', sort: 'status', cell: (p) => statusChip('tripRequest', p) },
    ],
    inspection: [
      { label: '巡檢時間', sort: 'time', cls: 'num', cell: (p) => fmtTime(appleMs(p.date)) },
      { label: '車牌', sort: 'plate', cls: 'nowrap', cell: (p) => text(p.vehiclePlateNumber) },
      { label: '類型', cls: 'opt', cell: (p) => enumLabel(fieldOf('inspection', 'type'), p.type) },
      { label: '駕駛', sort: 'driver', cls: 'nowrap', cell: (p) => text(p.driverName) },
      { label: '缺陷', cls: 'num', cell: (p) => String((Array.isArray(p.lines) ? p.lines : []).filter((l) => l && l.status === 'defect').length) },
      { label: '結果', sort: 'result', cell: (p) => statusChip('inspection', p) },
    ],
    workOrder: [
      { label: '開單時間', sort: 'time', cls: 'num', cell: (p) => fmtTime(appleMs(p.openedAt)) },
      { label: '標題', cell: (p) => text(p.title) },
      { label: '車牌', sort: 'plate', cls: 'nowrap', cell: (p) => text(p.vehiclePlateNumber) },
      { label: '負責人', cls: 'opt', cell: (p) => text(p.assignedTo) },
      { label: '金額', cls: 'num opt', cell: (p) => fmtNum(workOrderCost(p), 0) },
      { label: '狀態', sort: 'status', cell: (p) => statusChip('workOrder', p) },
    ],
    maintenance: [
      { label: '保養日期', sort: 'time', cls: 'num', cell: (p) => fmtDate(appleMs(p.maintenanceDate)) },
      { label: '車牌', sort: 'plate', cls: 'nowrap', cell: (p) => text(p.vehiclePlateNumber) },
      { label: '里程', sort: 'odometer', cls: 'num', cell: (p) => fmtNum(num(p.odometerReading, 0), 0) + ' km' },
      { label: '費用', sort: 'cost', cls: 'num', cell: (p) => fmtNum(num(p.cost, 0), 0) },
      { label: '備註', cls: 'clip opt', cell: (p) => text(p.notes) },
    ],
    maintenanceItem: [
      { label: '車牌', sort: 'plate', cls: 'nowrap', cell: (p) => text(p.vehiclePlateNumber) },
      { label: '項目', sort: 'name', cell: (p) => text(p.name) },
      { label: '間隔', cls: 'opt', cell: (p) => [p.intervalKm > 0 ? fmtNum(p.intervalKm, 0) + ' km' : '', p.intervalMonths > 0 ? p.intervalMonths + ' 個月' : ''].filter(Boolean).join('・') || '—' },
      { label: '上次保養', sort: 'time', cls: 'num', cell: (p) => fmtDate(appleMs(p.lastServiceDate)) },
    ],
    part: [
      { label: '名稱', sort: 'name', cell: (p) => text(p.name) },
      { label: '料號', cls: 'num opt', cell: (p) => text(p.partNumber) },
      { label: '庫存', sort: 'stock', cls: 'num', cell: (p) => `${fmtNum(num(p.stockQuantity, 0), 2)} ${text(p.unit) === '—' ? '' : p.unit}` },
      { label: '單價', sort: 'cost', cls: 'num opt', cell: (p) => fmtNum(num(p.unitCost, 0), 2) },
      { label: '', cell: (p) => statusChip('part', p) },
    ],
    preset: [
      { label: '公司名稱', cell: (p) => text(p.companyName) },
      { label: '預設起點', cell: (p) => text(p.defaultOrigin) },
      { label: '最近修改', sort: 'modified', cls: 'num', cell: (p) => fmtTime(appleMs(p.lastModifiedAt)) },
    ],
  };

  const LIST_INTRO = {
    driver: '駕駛人資料（姓名、電話、駕照）。主機沒有使用者帳號：登入的是配對的裝置（見「裝置」），駕駛裝置可以綁定一位駕駛人。',
    vehicle: '車隊的車輛。車牌是車趟、保養、工單、巡檢對應車輛的依據，請在 App 修改車牌。',
    trip: '出車與回車的紀錄。可依狀態、車牌、駕駛人、期間篩選；點一筆看詳情、修改或回車。',
    tripRequest: '駕駛送出的用車申請。待簽核的申請可以在詳情核准（建立車趟）或退回。',
    inspection: '出車前、收車後的巡檢紀錄；結果由明細判斷。',
    workOrder: '維修工單。完工請在 App 操作（會扣零件庫存並寫保養紀錄）。',
    maintenance: '已完成的保養紀錄。',
    maintenanceItem: '各車的保養項目與間隔。',
    part: '零件與庫存。',
  };

  const PAGE_SIZE = 50;
  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
  /** 日期（YYYY-MM-DD，這台電腦的時區）的開始時刻（毫秒）。 */
  function dayStartMs(date, plusDays) {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(y, m - 1, d + (plusDays || 0)).getTime();
  }

  async function listView(panel, route, entity, query) {
    const es = state.schema.entities[entity];
    const hasPlate = fieldsOf(entity).some((f) => f.key === 'vehiclePlateNumber');
    const hasDriver = ['trip', 'inspection', 'tripRequest'].includes(entity);
    const params = new URLSearchParams({ entity, limit: String(PAGE_SIZE) });
    for (const k of ['q', 'status', 'plate', 'driverId', 'deviceId', 'sort', 'order', 'offset']) {
      const v = query.get(k);
      if (v) params.set(k, v);
    }
    const from = query.get('from');
    const to = query.get('to');
    if (from && ISO_DATE.test(from)) params.set('from', String(dayStartMs(from)));
    if (to && ISO_DATE.test(to)) params.set('to', String(dayStartMs(to, 1)));
    const [res] = await Promise.all([call('GET', 'admin/records?' + params), ensureVehicles(), hasDriver ? ensureDrivers() : null]);

    const go = (changes) => {
      const q = new URLSearchParams(query);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === undefined || v === '') q.delete(k);
        else q.set(k, String(v));
      }
      if (!('offset' in changes)) q.delete('offset');
      navigate(hashFor(route, q));
    };

    // 篩選列
    const qInput = h('input', { type: 'search', id: 'f-q', value: query.get('q') || '', maxlength: '100', placeholder: '搜尋', 'aria-label': '搜尋' });
    const controls = [h('div', { class: 'field wide' }, h('label', { for: 'f-q', text: '搜尋' }), qInput)];
    const selects = {};
    const statuses = Object.entries(es.statuses || {});
    if (statuses.length) {
      selects.status = h('select', { id: 'f-status' }, h('option', { value: '', text: '全部' }),
        statuses.map(([v, label]) => h('option', { value: v, selected: query.get('status') === v, text: label })));
      controls.push(h('div', { class: 'field' }, h('label', { for: 'f-status', text: '狀態' }), selects.status));
    }
    if (hasPlate) {
      selects.plate = h('select', { id: 'f-plate' }, h('option', { value: '', text: '全部車輛' }),
        (state.vehicles || []).map((v) => v.payload && v.payload.plateNumber).filter(Boolean)
          .map((plate) => h('option', { value: plate, selected: query.get('plate') === plate, text: plate })));
      controls.push(h('div', { class: 'field' }, h('label', { for: 'f-plate', text: '車輛' }), selects.plate));
    }
    if (hasDriver) {
      selects.driverId = h('select', { id: 'f-driver' }, h('option', { value: '', text: '全部駕駛人' }),
        (state.drivers || []).filter((d) => d.payload).map((d) => h('option', { value: d.id, selected: query.get('driverId') === d.id, text: d.payload.name })));
      controls.push(h('div', { class: 'field' }, h('label', { for: 'f-driver', text: '駕駛人' }), selects.driverId));
    }
    let fromInput = null;
    let toInput = null;
    if (es.time) {
      fromInput = h('input', { type: 'date', id: 'f-from', value: from && ISO_DATE.test(from) ? from : '' });
      toInput = h('input', { type: 'date', id: 'f-to', value: to && ISO_DATE.test(to) ? to : '' });
      controls.push(h('div', { class: 'field' }, h('label', { for: 'f-from', text: '從' }), fromInput),
        h('div', { class: 'field' }, h('label', { for: 'f-to', text: '到' }), toInput));
    }
    const form = h('form', { class: 'filters', role: 'search' }, controls,
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'submit', text: '套用' }),
        h('button', { class: 'btn ghost small', type: 'button', text: '清除', onclick: () => navigate('#' + route) })));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      go({
        q: qInput.value.trim(), status: selects.status ? selects.status.value : null, plate: selects.plate ? selects.plate.value : null,
        driverId: selects.driverId ? selects.driverId.value : null, from: fromInput ? fromInput.value : null, to: toInput ? toInput.value : null,
      });
    });

    // 表格
    const sort = query.get('sort') || es.defaultSort;
    const order = query.get('order') || es.defaultOrder;
    const cols = COLUMNS[entity];
    const head = h('tr', null, cols.map((c) => {
      if (!c.sort) return h('th', { scope: 'col', class: c.cls && c.cls.includes('opt') ? 'opt' : null, text: c.label });
      const active = sort === c.sort;
      return h('th', { scope: 'col', class: c.cls && c.cls.includes('opt') ? 'opt' : null, 'aria-sort': active ? (order === 'asc' ? 'ascending' : 'descending') : 'none' },
        h('button', { type: 'button', class: 'sort', onclick: () => go({ sort: c.sort, order: active && order === 'asc' ? 'desc' : active ? 'asc' : es.sorts[c.sort] && c.sort === es.defaultSort ? es.defaultOrder : 'asc' }) },
          c.label, active ? (order === 'asc' ? ' ▲' : ' ▼') : ''));
    }));
    const rows = res.records.map((r) => {
      const tr = h('tr', { class: 'link' }, cols.map((c, i) => {
        const v = r.payload ? c.cell(r.payload) : '—';
        const td = h('td', { class: c.cls || null });
        if (i === 0) td.append(recordLink(entity, r.id, typeof v === 'string' ? v : '開啟'));
        else if (v instanceof Node) td.append(v);
        else td.textContent = v === undefined || v === null || v === '' ? '—' : String(v);
        if (i === 0 && !(typeof v === 'string')) td.firstChild.textContent = '開啟';
        return td;
      }));
      tr.addEventListener('click', (ev) => {
        if (ev.target.closest('a')) return;
        navigate(`#r/${entity}/${encodeURIComponent(r.id)}`);
      });
      return tr;
    });
    const offset = Number(query.get('offset') || 0);
    const pager = h('div', { class: 'pager' },
      h('span', { role: 'status', text: res.total === 0 ? '沒有符合的資料' : `第 ${offset + 1}–${offset + res.records.length} 筆，共 ${res.total} 筆` }),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost small', type: 'button', text: '上一頁', disabled: offset <= 0, onclick: () => go({ offset: Math.max(0, offset - PAGE_SIZE) || null }) }),
        h('button', { class: 'btn ghost small', type: 'button', text: '下一頁', disabled: offset + res.records.length >= res.total, onclick: () => go({ offset: offset + PAGE_SIZE }) })));
    const tableNode = res.records.length === 0
      ? h('div', { class: 'tablewrap' }, h('p', { class: 'empty', text: hasFilters(query) ? '沒有符合條件的資料，試試清除篩選。' : `還沒有${ENTITY[entity]}。` }))
      : h('div', { class: 'tablewrap' }, labelCells(h('table', null, h('thead', null, head), h('tbody', null, rows))));

    // 手機上篩選欄位很多：收在「篩選」裡，有條件時預設展開
    const filterBox = h('details', { class: 'filterbox', open: hasFilters(query) || window.matchMedia('(min-width: 641px)').matches },
      h('summary', { text: hasFilters(query) ? '篩選（已套用）' : '篩選' }), form);
    clear(panel).append(card(sectionTitle(route, entity), LIST_INTRO[entity] || null,
      subtabs(route), filterBox, tableNode, pager));
  }

  const hasFilters = (query) => ['q', 'status', 'plate', 'driverId', 'deviceId', 'from', 'to'].some((k) => query.get(k));

  function sectionTitle(route, entity) {
    return ENTITY[entity] || NAV.find(([id]) => id === route)?.[1] || '';
  }

  function subtabs(route) {
    const tabs = SUBTABS[ROUTE_NAV[route] || route];
    if (!tabs) return null;
    return h('nav', { class: 'subtabs', 'aria-label': '分類' },
      tabs.map(([id, label]) => h('a', { href: '#' + id, 'aria-current': id === route ? 'page' : null, text: label })));
  }

  // ───────── 詳情 ─────────

  async function detailView(panel, entity, id) {
    const [d] = await Promise.all([call('GET', `admin/records/${entity}/${encodeURIComponent(id)}`), ensureVehicles(), ensureDrivers(), ensureDevices()]);
    const rec = d.record;
    const p = rec.payload;
    const es = state.schema.entities[entity];
    const back = h('a', { href: '#' + (ENTITY_ROUTE[entity] || 'overview'), class: 'small', text: `← ${ENTITY[entity]}清單` });

    // 標題與動作
    const actions = [];
    if (p) {
      const editable = fieldsOf(entity).some((f) => f.edit && !(entity === 'trip' && f.key === 'isCompleted'));
      if (entity === 'trip' && p.isCompleted !== true) {
        actions.push(h('button', { class: 'btn small', type: 'button', text: '回車', onclick: () => editDialog(entity, rec, 'complete') }));
      }
      if (entity === 'tripRequest' && p.status === 'pending') {
        actions.push(h('button', { class: 'btn small', type: 'button', text: '核准', onclick: () => decideDialog(rec, 'approve') }));
        actions.push(h('button', { class: 'btn danger small', type: 'button', text: '退回', onclick: () => decideDialog(rec, 'reject') }));
      }
      if (editable && entity !== 'tripRequest') {
        actions.push(h('button', { class: 'btn ghost small', type: 'button', text: '修改', onclick: () => editDialog(entity, rec, 'edit') }));
      }
      actions.push(h('button', { class: 'btn danger small', type: 'button', text: '刪除', onclick: () => deleteDialog(entity, rec) }));
    }
    const by = rec.updatedBy ? (rec.updatedBy.name || shortId(rec.updatedBy.deviceId)) : '—';
    const head = h('section', { class: 'card' },
      back,
      h('div', { class: 'detailhead' },
        h('h1', { text: `${ENTITY[entity]}：${titleOf(entity, p)}` }), statusChip(entity, p), h('span', { class: 'spacer' }), actions),
      h('p', { class: 'muted small', text: `版本 ${rec.revision}・最近寫入 ${fmtTime(rec.updatedAt)}（${by}）・UUID ${rec.id}` }),
      rec.deleted ? banner('warn', '這筆資料已被刪除', '只保留修改前後歷史。') : null);

    const parts = [head];
    if (p) {
      parts.push(card('內容', null, fieldsGrid(entity, p)));
      if (entity === 'trip') parts.push(tripLocationCard(p, d.location));
    }
    for (const [key, rel] of Object.entries(d.related || {})) parts.push(relatedCard(entity, p, key, rel));
    const hist = h('div');
    parts.push(card('修改前後歷史', '每一次寫入（App、網頁管理、連鎖刪除）與沒有套用的 App 修改（拒絕、版本衝突、略過）。', hist));
    clear(panel).append(...parts);
    await renderHistory(hist, { entity, id: rec.id }, true);
  }

  function fieldsGrid(entity, p) {
    const shown = fieldsOf(entity).filter((f) => !f.key.startsWith('departure') && !(entity === 'trip' && f.key === 'driver' && p.driverEntityUUID));
    const known = new Set(fieldsOf(entity).map((f) => f.key));
    const extra = Object.keys(p).filter((k) => !known.has(k) && k !== 'entityUUID');
    return h('dl', { class: 'fields' },
      shown.map((f) => {
        const v = fieldValue(entity, f, p[f.key]);
        return h('div', null, h('dt', { text: f.label }), h('dd', null, v instanceof Node ? v : String(v)));
      }),
      extra.map((k) => h('div', null, h('dt', { class: 'mono', text: k }), h('dd', { class: 'small', text: JSON.stringify(p[k]) }))));
  }

  /** 車趟的出發定位、出車中的即時位置；路線軌跡只在出車的裝置上。 */
  function tripLocationCard(p, live) {
    const items = [];
    const osm = (lat, lon) => h('a', {
      href: `https://www.openstreetmap.org/?mlat=${lat.toFixed(5)}&mlon=${lon.toFixed(5)}#map=16/${lat.toFixed(5)}/${lon.toFixed(5)}`,
      target: '_blank', rel: 'noopener noreferrer', class: 'mono', text: `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
    });
    const status = enumLabel(fieldOf('trip', 'departureLocationStatus'), p.departureLocationStatus);
    if (typeof p.departureLatitude === 'number' && typeof p.departureLongitude === 'number') {
      items.push(h('div', null, h('dt', { text: '出發位置' }), h('dd', null, osm(p.departureLatitude, p.departureLongitude),
        h('div', { class: 'muted small', text: `${status}・±${fmtNum(num(p.departureHorizontalAccuracy, 0), 0)} m・${fmtTime(appleMs(p.departureLocationTime))}` }))));
    } else {
      items.push(h('div', null, h('dt', { text: '出發位置' }), h('dd', { text: p.departureLocationStatus ? status : '沒有記錄（App 8.1 以前的車趟，或沒有開啟路線記錄）' })));
    }
    if (live) {
      items.push(h('div', null, h('dt', { text: '即時位置' }), h('dd', null, osm(live.latitude, live.longitude),
        h('div', { class: 'muted small', text: `${text(live.deviceName)}・${fmtAgo(appleMs(live.timestamp))}${live.stale ? '（超過 5 分鐘沒有更新）' : ''}` }))));
    }
    return card('位置', '路線軌跡只存在出車的裝置上（App 的車趟詳情、路線回放）；主機只有出發定位與出車中的即時位置。', h('dl', { class: 'fields' }, items));
  }

  const RELATED_TITLE = {
    trips: '車趟', vehicles: '車輛', drivers: '駕駛人', tripRequests: '用車申請', maintenance: '保養紀錄', maintenanceItems: '保養項目',
    workOrders: '工單', inspections: '巡檢', parts: '零件', devices: '綁定的裝置',
  };
  const RELATED_NOTE = {
    trip: { inspections: '同車、出車前 1 天到回車後 1 天的巡檢', workOrders: '同車、這段期間開著的工單' },
    inspection: { trips: '同車、巡檢前後 1 天內出車的車趟' },
  };

  function relatedCard(entity, p, key, rel) {
    const title = RELATED_TITLE[key] || key;
    if (Array.isArray(rel)) {
      const rows = rel.map((dv) => h('tr', null,
        h('td', { text: dv.name }), h('td', { text: ROLE[dv.role] || dv.role }), h('td', { class: 'nowrap', text: fmtAgo(dv.lastSeenAt) }),
        h('td', null, dv.revokedAt ? h('span', { class: 'chip', text: '已解除配對' }) : h('span', { class: 'chip ok', text: '配對中' }))));
      return card(title, null, table(['裝置', '角色', '最近連線', '狀態'], rows, '沒有綁定的裝置。'), h('div', { class: 'row end' }, h('a', { href: '#devices', class: 'small', text: '到裝置管理' })));
    }
    const cols = COLUMNS[rel.entity] || [];
    const rows = rel.records.map((r) => h('tr', { class: 'link', onclick: (ev) => { if (!ev.target.closest('a')) navigate(`#r/${rel.entity}/${encodeURIComponent(r.id)}`); } },
      cols.map((c, i) => {
        const v = r.payload ? c.cell(r.payload) : '—';
        const td = h('td', { class: c.cls || null });
        if (i === 0) td.append(recordLink(rel.entity, r.id, typeof v === 'string' ? v : '開啟'));
        else if (v instanceof Node) td.append(v);
        else td.textContent = v === undefined || v === null || v === '' ? '—' : String(v);
        return td;
      })));
    const more = [];
    if (rel.total > rel.records.length) more.push(h('span', { class: 'muted small', text: `只顯示 ${rel.records.length} 筆，共 ${rel.total} 筆` }));
    const listRoute = ENTITY_ROUTE[rel.entity];
    const q = new URLSearchParams();
    if (entity === 'vehicle' && p && p.plateNumber && fieldsOf(rel.entity).some((f) => f.key === 'vehiclePlateNumber')) q.set('plate', p.plateNumber);
    if (entity === 'driver' && ['trip', 'inspection', 'tripRequest'].includes(rel.entity)) q.set('driverId', parseHash().parts[2] || '');
    if (listRoute && q.toString()) more.push(h('a', { href: hashFor(listRoute, q), class: 'small', text: '在清單中查看全部' }));
    const note = (RELATED_NOTE[entity] || {})[key];
    return card(`${title}（${rel.total}）`, note || null,
      rel.records.length ? h('div', { class: 'tablewrap' }, labelCells(h('table', null, h('thead', null, h('tr', null, cols.map((c) => h('th', { scope: 'col', class: c.cls && c.cls.includes('opt') ? 'opt' : null, text: c.label })))), h('tbody', null, rows))))
        : h('p', { class: 'muted', text: `沒有相關的${title}。` }),
      more.length ? h('div', { class: 'row end' }, more) : null);
  }

  // ───────── 修改前後歷史 ─────────

  /** 歷史列表（詳情頁與「修改歷史」共用）。single：同一筆資料（顯示版本比較）。 */
  async function renderHistory(host, filter, single) {
    const piiKey = filter.entity === 'driver' || !filter.entity;
    let pii = false;
    let next = null;
    const entries = [];
    const list = h('ul', { class: 'timeline' });
    const more = h('button', { class: 'btn ghost small', type: 'button', text: '載入更多', hidden: true });
    const compareHost = h('div');
    const retention = h('p', { class: 'muted small', hidden: true });
    const load = async (reset) => {
      const q = new URLSearchParams({ limit: single ? '100' : '50' });
      for (const k of ['entity', 'id', 'outcome', 'source']) if (filter[k]) q.set(k, filter[k]);
      if (!reset && next) q.set('before', String(next));
      if (pii) q.set('pii', '1');
      const r = await call('GET', 'admin/history?' + q);
      if (reset) {
        entries.length = 0;
        clear(list);
      }
      entries.push(...r.entries);
      if (!single && typeof r.retentionDays === 'number') {
        retention.textContent = r.retentionDays > 0
          ? `主機設定只保留最近 ${r.retentionDays} 天的修改前後歷史，較舊的會自動刪除（稽核紀錄不受影響）。`
          : '修改前後歷史不會自動刪除（主機可以設定保留天數，見架設說明）。';
        retention.hidden = false;
      }
      for (const e of r.entries) list.append(historyItem(e, single));
      next = r.next;
      more.hidden = !next;
      if (entries.length === 0) list.append(h('li', { class: 'muted', text: '還沒有修改前後歷史（1.2.0 之前的修改沒有紀錄）。' }));
      if (single) renderCompare(compareHost, filter.entity, entries);
    };
    more.addEventListener('click', async () => {
      more.disabled = true;
      try {
        await load(false);
      } catch (e) {
        if (e.status !== 401) toast(e.message);
      }
      more.disabled = false;
    });
    const tools = [];
    if (piiKey) {
      const btn = h('button', { class: 'btn ghost small', type: 'button', text: '顯示個資' });
      btn.addEventListener('click', async () => {
        if (!pii && !window.confirm('要顯示駕駛人的電話、證號與備註嗎？這次查看會記在稽核紀錄。')) return;
        pii = !pii;
        btn.disabled = true;
        try {
          await load(true);
        } catch (e) {
          pii = !pii; // 沒有通過再驗證或載入失敗：維持原本的顯示
          if (e.status !== 401) toast(e.message);
        }
        btn.disabled = false;
        btn.textContent = pii ? '遮蔽個資' : '顯示個資';
      });
      tools.push(h('span', { class: 'muted small', text: '駕駛人的電話、證號、備註預設遮蔽。' }), btn);
    }
    clear(host).append(...[tools.length ? h('div', { class: 'row' }, tools) : null, retention, compareHost, list, h('div', { class: 'row' }, more)].filter(Boolean));
    await load(true);
  }

  function historyItem(e, single) {
    const label = `${OPERATION[e.operation] || e.operation}${single ? '' : ENTITY[e.entity] || e.entity}`;
    const chips = [
      h('span', { class: 'chip' + (e.outcome === 'applied' ? '' : e.outcome === 'conflict' || e.outcome === 'rejected' ? ' danger' : ' warn'), text: OUTCOME[e.outcome] || e.outcome }),
      h('span', { class: 'chip accent', text: SOURCE[e.source] || e.source }),
    ];
    const reason = e.reason ? (REASON_CODE[e.reason] || e.reason) : null;
    const diffHost = h('div', { hidden: true });
    const toggle = h('button', { class: 'btn ghost small', type: 'button', text: '查看差異', 'aria-expanded': 'false' });
    toggle.addEventListener('click', () => {
      const open = diffHost.hidden;
      diffHost.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? '收起' : '查看差異';
      if (open && !diffHost.firstChild) {
        const keys = Array.isArray(e.changedFields) && e.changedFields.length ? e.changedFields
          : [...new Set([...Object.keys(e.before || {}), ...Object.keys(e.after || {})])].filter((k) => k !== 'lastModifiedAt');
        diffHost.append(diffTable(e.entity, e.before, e.after, keys, e.outcome === 'applied' ? ['修改前', '修改後'] : ['主機上的內容', '送來的內容（沒有套用）']));
      }
    });
    return h('li', null,
      h('div', { class: 'meta' },
        h('strong', { text: label }), chips,
        h('span', { class: 'muted', text: `${fmtTime(e.at)}・${text(e.actor && e.actor.name)}・版本 ${e.revision}` }),
        single ? null : recordLink(e.entity, e.entityId, shortId(e.entityId))),
      reason ? h('div', { class: 'small', text: `原因：${reason}` }) : null,
      Array.isArray(e.changedFields) && e.changedFields.length && e.operation !== 'create'
        ? h('div', { class: 'muted small', text: '變更：' + e.changedFields.map((k) => (fieldOf(e.entity, k) || {}).label || k).join('、') }) : null,
      (e.before || e.after) ? h('div', { class: 'row' }, toggle) : null,
      diffHost);
  }

  /** 兩份內容的差異（只列 keys）。 */
  function diffTable(entity, before, after, keys, titles) {
    const rows = keys.map((k) => {
      const f = fieldOf(entity, k) || { key: k, label: k, type: 'text' };
      const fmt = (obj) => {
        if (!obj || !(k in obj)) return '（沒有）';
        const v = fieldValue(entity, f, obj[k]);
        return v instanceof Node ? v : String(v);
      };
      return h('tr', null, h('th', { scope: 'row', text: f.label }), h('td', { class: 'before' }, fmt(before)), h('td', { class: 'after' }, fmt(after)));
    });
    return h('div', { class: 'tablewrap' }, h('table', { class: 'diff' },
      h('thead', null, h('tr', null, h('th', { scope: 'col', text: '欄位' }), h('th', { scope: 'col', text: titles[0] }), h('th', { scope: 'col', text: titles[1] }))),
      h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: '3', class: 'empty', text: '沒有差異' })))));
  }

  /** 指定版本比較：每一筆已套用的紀錄的「修改後」就是那個版本的完整內容。 */
  function renderCompare(host, entity, entries) {
    const versions = entries.filter((e) => e.outcome === 'applied' && e.after).sort((a, b) => a.revision - b.revision);
    clear(host);
    if (versions.length < 2) return;
    const opt = (sel) => versions.map((e) => h('option', { value: String(e.revision), selected: e.revision === sel, text: `版本 ${e.revision}（${fmtTime(e.at)}）` }));
    const a = h('select', { id: 'cmp-a', class: 'inline' }, opt(versions[versions.length - 2].revision));
    const b = h('select', { id: 'cmp-b', class: 'inline' }, opt(versions[versions.length - 1].revision));
    const out = h('div');
    const show = () => {
      const ea = versions.find((e) => String(e.revision) === a.value);
      const eb = versions.find((e) => String(e.revision) === b.value);
      const keys = [...new Set([...Object.keys(ea.after), ...Object.keys(eb.after)])].filter((k) => k !== 'lastModifiedAt' && JSON.stringify(ea.after[k]) !== JSON.stringify(eb.after[k]));
      clear(out).append(diffTable(entity, ea.after, eb.after, keys, [`版本 ${ea.revision}`, `版本 ${eb.revision}`]));
    };
    a.addEventListener('change', show);
    b.addEventListener('change', show);
    host.append(h('div', { class: 'stack' },
      h('div', { class: 'row' }, h('label', { for: 'cmp-a', class: 'small', text: '比較版本' }), a, h('span', { text: '與' }), b), out));
    show();
  }

  // ───────── 對話框 ─────────

  let openDialogEl = null;

  /** 還沒確認保存的恢復碼（data-keep）不會因為換頁或其他動作關閉：關閉後就無法再查看。 */
  function closeDialog() {
    if (openDialogEl && openDialogEl.dataset.keep) return;
    if (openDialogEl) {
      try {
        openDialogEl.close();
      } catch {
        /* 已關閉 */
      }
      openDialogEl.remove();
      openDialogEl = null;
    }
  }

  function showDialog(title, ...children) {
    closeDialog();
    const dlg = h('dialog', { 'aria-label': title }, h('div', { class: 'dlg' }, h('h2', { text: title }), children));
    dlg.addEventListener('close', () => {
      if (openDialogEl === dlg) openDialogEl = null;
      dlg.remove();
    });
    document.body.append(dlg);
    openDialogEl = dlg;
    dlg.showModal();
    return dlg;
  }

  // ───────── 兩步驟驗證（1.3.0） ─────────

  /** 驗證碼（6 位數）或恢復碼的輸入欄位；`body()` 是送給主機的內容，沒有輸入時 null。 */
  function codeField(id, hint) {
    const input = h('input', { type: 'text', id, class: 'code otp', inputmode: 'text', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', maxlength: '20', required: true });
    return {
      input,
      node: h('div', { class: 'field' }, h('label', { for: id, text: '驗證碼或恢復碼' }), input,
        h('span', { class: 'hint', text: hint || '驗證器 App 顯示的 6 位數驗證碼；手機不在身邊時，輸入一組恢復碼（每組只能用一次）。' })),
      body() {
        const v = input.value.trim();
        if (v === '') return null;
        return /^[0-9\s]+$/.test(v) ? { totp: v } : { recoveryCode: v };
      },
    };
  }

  const codeError = (e) => (e.code === 'rate_limited' ? `${e.message}（約 ${Math.ceil((e.retryAfter || 900) / 60)} 分鐘）` : e.message);

  /**
   * 要求輸入驗證碼的對話框（獨立於其他對話框，不會把下面的關掉）。`submit(body)` 成功時關閉並回傳 true，取消時 false；
   * 主機拒絕時留在對話框顯示原因。
   */
  const askDialogs = new Set();
  function askCode(title, text, okLabel, submit, danger = false) {
    return new Promise((resolve) => {
      const field = codeField('verify-code');
      const status = h('div', { 'aria-live': 'polite' });
      const ok = h('button', { class: danger ? 'btn danger' : 'btn', type: 'submit', text: okLabel });
      const cancel = h('button', { class: 'btn ghost', type: 'button', text: '取消' });
      const form = h('form', { class: 'stack', novalidate: true }, h('p', { text }), field.node, status, h('div', { class: 'row' }, ok, cancel));
      const dlg = h('dialog', { 'aria-label': title }, h('div', { class: 'dlg' }, h('h2', { text: title }), form));
      let done = false;
      askDialogs.add(dlg);
      dlg.addEventListener('close', () => {
        askDialogs.delete(dlg);
        dlg.remove();
        resolve(done);
      });
      cancel.addEventListener('click', () => dlg.close());
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const body = field.body();
        if (!body) {
          clear(status).append(banner('error', '請輸入驗證碼。'));
          return;
        }
        ok.disabled = true;
        try {
          await submit(body);
          done = true;
          dlg.close();
        } catch (e) {
          ok.disabled = false;
          if (e.status === 401) dlg.close();
          clear(status).append(banner('error', codeError(e)));
          field.input.value = '';
          field.input.focus();
        }
      });
      document.body.append(dlg);
      dlg.showModal();
      field.input.focus();
    });
  }

  /** 敏感操作前的重新驗證；通過後 15 分鐘內不用再輸入。同時有好幾個請求需要時共用同一個對話框。 */
  let verifying = null;
  function verifyIdentity() {
    verifying ||= askCode('請再驗證一次', '這個操作需要兩步驟驗證。通過後 15 分鐘內不用再輸入。', '繼續', (body) => call('POST', 'admin/totp/verify', body, true, null, false))
      .finally(() => { verifying = null; });
    return verifying;
  }

  /** 在這個瀏覽器裡產生 QR Code（內容含密鑰，不送到任何地方）。固定白底黑點，深色模式也能掃描。 */
  function qrSvg(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text, 'Byte');
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    const el = (tag, attrs) => {
      const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
      return e;
    };
    const svg = el('svg', { viewBox: `0 0 ${n + 8} ${n + 8}`, class: 'qr', role: 'img', 'aria-label': '驗證器 App 掃描用的 QR Code', 'shape-rendering': 'crispEdges' });
    svg.append(el('rect', { width: n + 8, height: n + 8, fill: '#fff' }), el('path', { d, fill: '#000' }));
    return svg;
  }

  /** 顯示恢復碼（只出現一次）：勾選已保存之後才能關閉。 */
  function showRecoveryCodes(codes) {
    const text = `FleetDispatch Server 恢復碼\n主機：${state.info.name}\n產生時間：${fmtTime(Date.now())}\n每組只能用一次。\n\n${codes.join('\n')}\n`;
    const close = h('button', { class: 'btn', type: 'button', text: '完成', disabled: true, onclick: () => closeDialog() });
    const leaving = (ev) => ev.preventDefault();
    const keep = (on) => {
      close.disabled = on;
      if (on) dlg.dataset.keep = '1';
      else delete dlg.dataset.keep;
      window[on ? 'addEventListener' : 'removeEventListener']('beforeunload', leaving);
    };
    const saved = h('input', { type: 'checkbox', id: 'codes-saved', onchange: (ev) => keep(!ev.currentTarget.checked) });
    const download = () => {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
      const a = h('a', { href: url, download: 'FleetDispatch-recovery-codes.txt' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const dlg = showDialog('請保存恢復碼',
      h('p', { text: '驗證器遺失時，用恢復碼代替驗證碼。每組只能用一次，離開這個畫面後就無法再查看。請存在密碼管理工具，或印出來放在安全的地方，不要和手機放在一起。' }),
      h('ul', { class: 'recovery', 'aria-label': '恢復碼' }, codes.map((c) => h('li', { text: c }))),
      h('div', { class: 'row' }, copyButton(codes.join('\n'), '複製全部'), h('button', { class: 'btn ghost small', type: 'button', text: '下載文字檔', onclick: download })),
      h('label', { class: 'check', for: 'codes-saved' }, saved, h('span', { text: '我已經保存恢復碼' })),
      h('div', { class: 'row' }, close));
    dlg.addEventListener('cancel', (ev) => { if (!saved.checked) ev.preventDefault(); });
    keep(true);
    return new Promise((r) => dlg.addEventListener('close', r));
  }

  function reasonField(id) {
    const input = h('input', { type: 'text', id, maxlength: '500', required: true, autocomplete: 'off' });
    const chips = h('div', { class: 'reasons' }, (state.schema.reasons || []).map((r) => h('button', { type: 'button', text: r, onclick: () => { input.value = r; input.focus(); } })));
    return { input, node: h('div', { class: 'field' }, h('label', { for: id, text: '原因（寫進修改前後歷史）' }), input, chips) };
  }

  /** 表單的輸入元件（依規格的欄位型別）。 */
  function inputFor(entity, f, value, idPrefix) {
    const id = `${idPrefix}-${f.key}`;
    let el;
    let read;
    switch (f.type) {
      case 'multiline':
        el = h('textarea', { id, maxlength: f.max ? String(f.max) : null });
        el.value = typeof value === 'string' ? value : '';
        read = () => el.value;
        break;
      case 'list':
        el = h('textarea', { id, placeholder: '一行一項' });
        el.value = Array.isArray(value) ? value.filter((x) => typeof x === 'string').join('\n') : '';
        read = () => el.value.split('\n').map((x) => x.trim()).filter(Boolean);
        break;
      case 'number':
      case 'integer':
        el = h('input', { type: 'number', id, step: f.type === 'integer' ? '1' : 'any', min: f.min !== undefined ? String(f.min) : null, max: f.max !== undefined ? String(f.max) : null, inputmode: 'decimal' });
        el.value = typeof value === 'number' ? String(value) : '';
        read = () => (el.value.trim() === '' ? null : Number(el.value));
        break;
      case 'bool':
        el = h('input', { type: 'checkbox', id, checked: value === true });
        read = () => el.checked;
        break;
      case 'time':
        el = h('input', { type: 'datetime-local', id, step: '60' });
        el.value = typeof value === 'number' ? localInputValue(appleMs(value)) : '';
        read = () => (el.value ? msToAppleSeconds(new Date(el.value).getTime()) : null);
        break;
      case 'date':
        el = h('input', { type: 'date', id });
        el.value = typeof value === 'number' ? localInputValue(appleMs(value)).slice(0, 10) : '';
        read = () => (el.value ? msToAppleSeconds(dayStartMs(el.value)) : null);
        break;
      case 'enum': {
        const values = (f.values || []).filter(([v]) => !(entity === 'workOrder' && f.key === 'status' && v === 'completed' && value !== 'completed'));
        el = h('select', { id }, values.map(([v, label]) => h('option', { value: v, selected: v === value, text: label })),
          value !== undefined && value !== null && !values.some(([v]) => v === value) ? h('option', { value: String(value), selected: true, text: `${value}（原值）` }) : null);
        read = () => el.value;
        break;
      }
      case 'plate':
        el = h('select', { id }, (state.vehicles || []).filter((v) => v.payload).map((v) => h('option', { value: v.payload.plateNumber, selected: v.payload.plateNumber === value, text: v.payload.plateNumber })),
          value && !vehicleByPlate(value) ? h('option', { value, selected: true, text: `${value}（車輛已不存在）` }) : null);
        read = () => el.value;
        break;
      case 'driverRef':
        el = h('select', { id }, h('option', { value: '', text: '（不指定）', disabled: true, selected: !value }),
          (state.drivers || []).filter((d) => d.payload).map((d) => h('option', { value: d.id, selected: d.id === String(value || '').toUpperCase(), text: d.payload.name })));
        read = () => el.value || null;
        break;
      default:
        el = h('input', { type: 'text', id, maxlength: f.max ? String(f.max) : null });
        el.value = typeof value === 'string' ? value : '';
        read = () => el.value;
    }
    const err = h('span', { class: 'error', id: id + '-err', role: 'alert' });
    el.setAttribute('aria-describedby', id + '-err');
    // 有沒有修改：比較輸入元件本身的狀態（時間欄位只到分鐘，不能拿換算後的值與原值比）
    const snapshot = () => (el.type === 'checkbox' ? String(el.checked) : el.value);
    const original = snapshot();
    const dirty = () => snapshot() !== original;
    const label = h('label', { for: id, text: f.label + (f.unit ? `（${f.unit}）` : '') });
    const node = f.type === 'bool'
      ? h('div', { class: 'field' }, h('label', { class: 'check', for: id }, el, h('span', { text: f.label })), err)
      : h('div', { class: 'field' }, label, el, f.hint ? h('span', { class: 'hint', text: f.hint }) : null, err);
    return { key: f.key, el, read, err, node, initial: value, dirty };
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  function localInputValue(ms) {
    if (ms === null) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  const msToAppleSeconds = (ms) => ms / 1000 - APPLE_EPOCH;

  /** 修改（mode：edit）或回車（complete）：填寫 → 預覽差異（主機檢查）→ 填原因 → 確認儲存。 */
  async function editDialog(entity, rec, mode) {
    await Promise.all([ensureVehicles(), ensureDrivers()]);
    const p = rec.payload;
    let fields = fieldsOf(entity).filter((f) => f.edit);
    if (entity === 'trip') {
      fields = fields.filter((f) => f.key !== 'isCompleted');
      if (mode === 'complete') fields = fields.filter((f) => ['endTime', 'odometerEnd', 'destinations', 'fuelType', 'fuelAmount', 'fuelCost', 'tollCost', 'parkingCost', 'didSwapBattery'].includes(f.key));
      else if (p.isCompleted !== true) fields = fields.filter((f) => f.key !== 'endTime' && f.key !== 'odometerEnd');
    }
    const prefix = 'edit';
    const inputs = fields.map((f) => {
      let v = p[f.key];
      if (mode === 'complete' && f.key === 'endTime') v = msToAppleSeconds(Date.now());
      if (mode === 'complete' && f.key === 'odometerEnd') v = undefined;
      return inputFor(entity, f, v, prefix);
    });
    const status = h('div');
    const preview = h('div');
    const reason = reasonField('edit-reason');
    reason.node.hidden = true;
    const previewBtn = h('button', { class: 'btn', type: 'submit', text: '預覽變更' });
    const saveBtn = h('button', { class: 'btn', type: 'button', text: '確認儲存', hidden: true });
    const cancel = h('button', { class: 'btn ghost', type: 'button', text: '取消', onclick: closeDialog });
    const form = h('form', { class: 'stack', novalidate: true }, h('div', { class: 'grid2' }, inputs.map((i) => i.node)), status, preview, reason.node,
      h('div', { class: 'row end' }, cancel, previewBtn, saveBtn));
    showDialog(mode === 'complete' ? `回車：${titleOf(entity, p)}` : `修改${ENTITY[entity]}：${titleOf(entity, p)}`,
      h('p', { class: 'muted small', text: `以版本 ${rec.revision} 修改。送出前主機會再檢查一次；期間被其他裝置改過時會請你重新載入。` }), form);

    const changes = () => {
      const out = {};
      for (const i of inputs) {
        const v = i.read();
        if (mode === 'complete' && ['endTime', 'odometerEnd', 'destinations'].includes(i.key)) {
          out[i.key] = v;
          continue;
        }
        if (i.dirty()) out[i.key] = v;
      }
      if (mode === 'complete') out.isCompleted = true;
      return out;
    };
    const clearErrors = () => inputs.forEach((i) => {
      i.err.textContent = '';
      i.el.removeAttribute('aria-invalid');
    });
    const showErrors = (fields) => {
      let first = null;
      for (const [k, msg] of Object.entries(fields || {})) {
        const i = inputs.find((x) => x.key === k);
        if (i) {
          i.err.textContent = msg;
          i.el.setAttribute('aria-invalid', 'true');
          first = first || i.el;
        } else {
          status.append(banner('error', k === '_' ? msg : `${k}：${msg}`));
        }
      }
      if (first) first.focus();
    };
    let pending = null;
    form.addEventListener('input', (ev) => {
      if (ev.target === reason.input) return;
      // 內容改了就要重新預覽
      pending = null;
      saveBtn.hidden = true;
      reason.node.hidden = true;
      previewBtn.hidden = false;
      clear(preview);
    });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      clearErrors();
      clear(status);
      clear(preview);
      const body = changes();
      if (Object.keys(body).length === 0) {
        status.append(banner('info', '沒有修改任何欄位。'));
        return;
      }
      for (const i of inputs) {
        if (i.el.validity && !i.el.validity.valid) {
          i.err.textContent = i.el.validationMessage;
          i.el.setAttribute('aria-invalid', 'true');
          i.el.focus();
          return;
        }
      }
      previewBtn.disabled = true;
      try {
        const r = await call('PATCH', `admin/records/${entity}/${encodeURIComponent(rec.id)}`, { expectedRevision: rec.revision, changes: body, dryRun: true });
        pending = body;
        preview.append(h('p', { class: 'small', text: '主機檢查通過，以下是會寫入的變更：' }),
          diffTable(entity, r.before, r.after, r.changedFields, ['修改前', '修改後']),
          (r.warnings || []).map((w) => banner('warn', w)));
        reason.node.hidden = false;
        previewBtn.hidden = true;
        saveBtn.hidden = false;
        reason.input.focus();
      } catch (e) {
        if (e.status === 401) return;
        if (e.code === 'invalid_changes') showErrors(e.data && e.data.fields);
        else if (e.code === 'revision_mismatch') conflictBanner(status, entity, rec);
        else status.append(banner('error', e.message));
      }
      previewBtn.disabled = false;
    });
    saveBtn.addEventListener('click', async () => {
      if (!pending) return;
      const why = reason.input.value.trim();
      if (!why) {
        reason.input.setAttribute('aria-invalid', 'true');
        reason.input.focus();
        toast('請填寫原因。');
        return;
      }
      saveBtn.disabled = true;
      try {
        await call('PATCH', `admin/records/${entity}/${encodeURIComponent(rec.id)}`, { expectedRevision: rec.revision, changes: pending, reason: why });
        closeDialog();
        invalidate();
        toast(mode === 'complete' ? '已回車' : '已儲存', 'ok');
        renderRoute();
        return;
      } catch (e) {
        if (e.status === 401) return;
        if (e.code === 'invalid_changes') showErrors(e.data && e.data.fields);
        else if (e.code === 'revision_mismatch') conflictBanner(status, entity, rec);
        else status.append(banner('error', e.message));
      }
      saveBtn.disabled = false;
    });
  }

  function conflictBanner(host, entity, rec) {
    clear(host).append(banner('error', '這筆資料已被其他裝置修改',
      '你看到的是舊的版本。請重新載入，確認最新的內容後再修改（你在這裡輸入的內容不會保留）。',
      h('button', { class: 'btn small', type: 'button', text: '重新載入', onclick: () => { closeDialog(); renderRoute(); } })));
    void entity;
    void rec;
  }

  /** 刪除：影響預覽 → 輸入確認文字與原因 → 刪除。 */
  async function deleteDialog(entity, rec) {
    const p = rec.payload;
    let impact;
    try {
      impact = await call('GET', `admin/records/${entity}/${encodeURIComponent(rec.id)}/impact`);
    } catch (e) {
      if (e.status !== 401) toast(e.message);
      return;
    }
    const cascade = Object.entries(impact.cascade || {}).filter(([, n]) => n > 0);
    const refs = Object.entries(impact.references || {}).filter(([, n]) => n > 0);
    const blocked = impact.blockers.length > 0;
    const confirmText = entity === 'vehicle' ? p.plateNumber : '刪除';
    const typed = h('input', { type: 'text', id: 'del-confirm', autocomplete: 'off' });
    const reason = reasonField('del-reason');
    const status = h('div');
    const go = h('button', { class: 'btn danger', type: 'button', text: '永久刪除', disabled: true });
    typed.addEventListener('input', () => {
      go.disabled = blocked || typed.value.trim() !== confirmText;
    });
    const REF_LABEL = { trips: '車趟（保留駕駛姓名，不會刪除）', devices: '綁定的裝置（綁定不會自動解除）', workOrders: '引用這個零件的工單' };
    showDialog(`刪除${ENTITY[entity]}：${titleOf(entity, p)}`,
      blocked ? impact.blockers.map((b) => banner('error', `不能刪除：${b.message}`, `${b.count} 筆`)) : null,
      banner('warn', '刪除是永久的', 'App 同步後也會刪除這筆資料；修改前後歷史會保留刪除前的內容。'),
      cascade.length ? h('div', null, h('p', { text: '會一併刪除：' }),
        h('ul', null, cascade.map(([k, n]) => h('li', { text: `${ENTITY[k] || k} ${n} 筆` })))) : null,
      refs.length ? h('div', null, h('p', { text: '引用這筆資料的：' }), h('ul', null, refs.map(([k, n]) => h('li', { text: `${REF_LABEL[k] || k} ${n} 筆` })))) : null,
      blocked ? null : h('div', { class: 'field' }, h('label', { for: 'del-confirm', text: `請輸入「${confirmText}」確認` }), typed),
      blocked ? null : reason.node,
      status,
      h('div', { class: 'row end' }, h('button', { class: 'btn ghost', type: 'button', text: '取消', onclick: closeDialog }), blocked ? null : go));
    go.addEventListener('click', async () => {
      const why = reason.input.value.trim();
      if (!why) {
        reason.input.focus();
        toast('請填寫原因。');
        return;
      }
      go.disabled = true;
      try {
        await call('POST', `admin/records/${entity}/${encodeURIComponent(rec.id)}/delete`, { expectedRevision: rec.revision, reason: why, expectedCascade: impact.cascade });
        closeDialog();
        invalidate();
        toast('已刪除', 'ok');
        navigate('#' + (ENTITY_ROUTE[entity] || 'overview'));
        return;
      } catch (e) {
        if (e.status === 401) return;
        if (e.code === 'impact_changed') clear(status).append(banner('error', '影響範圍已經改變', '預覽之後又有新的資料，請關閉後重新刪除以查看最新的影響。'));
        else if (e.code === 'revision_mismatch') conflictBanner(status, entity, rec);
        else clear(status).append(banner('error', e.message));
      }
      go.disabled = false;
    });
  }

  /** 用車申請：核准（可指派駕駛人）或退回（填原因）。 */
  async function decideDialog(rec, action) {
    await ensureDrivers();
    const p = rec.payload;
    const status = h('div');
    const driver = h('select', { id: 'dec-driver' }, h('option', { value: '', text: '（不指派，以申請人姓名出車）' }),
      (state.drivers || []).filter((d) => d.payload).map((d) => h('option', { value: d.id, selected: d.payload.name === p.requestedBy, text: d.payload.name })));
    const note = h('input', { type: 'text', id: 'dec-note', maxlength: '500' });
    const why = h('input', { type: 'text', id: 'dec-why', maxlength: '500' });
    const go = h('button', { class: action === 'approve' ? 'btn' : 'btn danger', type: 'button', text: action === 'approve' ? '核准並建立車趟' : '退回' });
    showDialog(`${action === 'approve' ? '核准' : '退回'}用車申請：${titleOf('tripRequest', p)}`,
      h('dl', { class: 'facts' },
        h('dt', { text: '申請人' }), h('dd', { text: text(p.requestedBy) }),
        h('dt', { text: '預計時間' }), h('dd', { text: `${fmtTime(appleMs(p.plannedStartTime))} → ${fmtTime(appleMs(p.plannedEndTime))}` }),
        h('dt', { text: '車輛' }), h('dd', { text: text(p.vehiclePlateNumber) }),
        h('dt', { text: '路線' }), h('dd', { text: routeText(p) })),
      action === 'approve'
        ? [h('p', { class: 'muted small', text: '核准後主機建立一趟出車中的車趟（與 App 的核准相同），起始里程取同一台車最後一趟的結束里程。' }),
          h('div', { class: 'field' }, h('label', { for: 'dec-driver', text: '指派駕駛人' }), driver),
          h('div', { class: 'field' }, h('label', { for: 'dec-note', text: '備註（選填，寫進修改前後歷史）' }), note)]
        : h('div', { class: 'field' }, h('label', { for: 'dec-why', text: '退回原因（申請人會看到）' }), why),
      status,
      h('div', { class: 'row end' }, h('button', { class: 'btn ghost', type: 'button', text: '取消', onclick: closeDialog }), go));
    go.addEventListener('click', async () => {
      const body = { expectedRevision: rec.revision };
      if (action === 'approve') {
        if (driver.value) body.driverId = driver.value;
        if (note.value.trim()) body.note = note.value.trim();
      } else {
        if (!why.value.trim()) {
          why.focus();
          toast('請填寫退回原因。');
          return;
        }
        body.rejectionReason = why.value.trim();
      }
      go.disabled = true;
      try {
        const r = await call('POST', `admin/requests/${encodeURIComponent(rec.id)}/${action}`, body);
        closeDialog();
        toast(action === 'approve' ? '已核准，已建立車趟' : '已退回', 'ok');
        refreshPendingBadge();
        if (r.trip) navigate(`#r/trip/${encodeURIComponent(r.trip.id)}`);
        else renderRoute();
        return;
      } catch (e) {
        if (e.status === 401) return;
        if (e.code === 'revision_mismatch') conflictBanner(status, 'tripRequest', rec);
        else clear(status).append(banner('error', e.code === 'request_not_pending' ? '這筆申請已經處理過了，請重新載入。' : e.message));
      }
      go.disabled = false;
    });
  }

  // ───────── 總覽 ─────────

  async function viewOverview(panel) {
    const count = async (q) => (await call('GET', 'admin/records?limit=1&' + q)).total;
    const [devices, codes, loc, vehicles, drivers, active, pending, recent, pendingList, activeList] = await Promise.all([
      ensureDevices(true), loadCodes(), call('GET', 'locations'), count('entity=vehicle'), count('entity=driver'),
      count('entity=trip&status=active'), count('entity=tripRequest&status=pending'), call('GET', 'admin/history?limit=8'),
      call('GET', 'admin/records?entity=tripRequest&status=pending&limit=5&sort=time&order=asc'),
      call('GET', 'admin/records?entity=trip&status=active&limit=5'),
    ]);
    const live = devices.filter(isActive);
    const admins = live.filter((d) => d.role === 'admin');
    const fresh = loc.locations.filter((l) => !l.stale);
    const parts = [];
    const web = state.me.web;
    if (web && web.remember && web.sessionUntil - Date.now() < 3 * 86400000) {
      parts.push(banner('warn', `這個瀏覽器的登入將在 ${fmtTime(web.sessionUntil)} 到期`,
        '到期後要用新的管理員配對碼重新登入。請先在「配對碼」建立管理員配對碼，或確認手機或平板的 App 也是管理員。'));
    }
    if (admins.length === 1 && admins[0].deviceId === state.me.deviceId) {
      parts.push(banner('warn', '目前只有這個瀏覽器是管理員',
        '建議建立一組「管理員」配對碼，讓你的手機或平板也成為管理員；這個瀏覽器的登入資料被清除時才不會失去管理權限。',
        h('button', { class: 'btn small', type: 'button', text: '建立管理員配對碼', onclick: () => { state.codePreset = 'admin'; navigate('#codes'); } })));
    }
    const stat = (k, v, href) => h(href ? 'a' : 'div', { class: 'stat', href: href || null, style: href ? 'text-decoration:none;color:inherit' : null },
      h('div', { class: 'k', text: k }), h('div', { class: 'v', text: String(v) }));
    parts.push(h('div', { class: 'stats' },
      stat('已配對裝置', live.length, '#devices'), stat('管理員', admins.length, '#devices'), stat('車輛', vehicles, '#vehicles'),
      stat('駕駛人', drivers, '#drivers'), stat('出車中', active, '#trips?status=active'), stat('待簽核申請', pending, '#requests?status=pending'),
      stat('有效配對碼', codes.length, '#codes'), stat('即時位置', fresh.length, '#locations')));
    const reqRows = pendingList.records.map((r) => h('tr', { class: 'link', onclick: () => navigate(`#r/tripRequest/${encodeURIComponent(r.id)}`) },
      h('td', null, recordLink('tripRequest', r.id, text(r.payload.requestedBy))), h('td', { class: 'num', text: fmtTime(appleMs(r.payload.plannedStartTime)) }),
      h('td', { class: 'nowrap', text: text(r.payload.vehiclePlateNumber) }), h('td', { class: 'clip opt', text: routeText(r.payload) })));
    parts.push(card('待簽核的用車申請', null, table(['申請人', '預計出發', '車牌', '路線'], reqRows, '目前沒有待簽核的申請。'),
      pending > 5 ? h('div', { class: 'row end' }, h('a', { href: '#requests?status=pending', class: 'small', text: `查看全部 ${pending} 筆` })) : null));
    const tripRows = activeList.records.map((r) => h('tr', { class: 'link', onclick: () => navigate(`#r/trip/${encodeURIComponent(r.id)}`) },
      h('td', null, recordLink('trip', r.id, text(r.payload.vehiclePlateNumber))), h('td', { text: text(r.payload.driver) }),
      h('td', { class: 'nowrap', text: fmtAgo(appleMs(r.payload.startTime)) }), h('td', { class: 'clip opt', text: routeText(r.payload) })));
    parts.push(card('出車中', null, table(['車牌', '駕駛', '出車', '路線'], tripRows, '目前沒有出車中的車趟。')));
    const histHost = h('ul', { class: 'timeline' }, recent.entries.map((e) => historyItem(e, false)));
    parts.push(card('最近的修改', null, recent.entries.length ? histHost : h('p', { class: 'muted', text: '還沒有修改前後歷史。' }),
      h('div', { class: 'row end' }, h('a', { href: '#history', class: 'small', text: '查看全部修改歷史' }))));
    const info = state.info;
    parts.push(card('主機', null, h('dl', { class: 'facts' },
      h('dt', { text: '名稱' }), h('dd', { text: info.name }),
      h('dt', { text: '主機 ID' }), h('dd', { class: 'mono', text: info.serverId }),
      h('dt', { text: '部署方式' }), h('dd', { text: VARIANT[info.variant] || info.variant }),
      h('dt', { text: '主機版本' }), h('dd', { class: 'mono', text: `${info.serverVersion}（API v${info.apiVersion}、資料表版本 ${info.schemaVersion ?? '—'}）` }),
      h('dt', { text: 'App 輸入的主機網址' }), h('dd', { class: 'mono', text: location.origin + BASE }))));
    clear(panel).append(...parts);
  }

  // ───────── 裝置 ─────────

  async function viewDevices(panel) {
    const [devices] = await Promise.all([ensureDevices(true), ensureDrivers()]);
    const drivers = (state.drivers || []).filter((d) => d.payload).map((d) => ({ uuid: d.id, name: d.payload.name }));
    const shown = devices
      .filter((d) => state.showRevoked || d.revokedAt === null)
      .sort((a, b) => (isActive(b) - isActive(a)) || ((b.lastSeenAt || 0) - (a.lastSeenAt || 0)));
    const rows = shown.map((d) => {
      const mine = d.deviceId === state.me.deviceId;
      const active = isActive(d);
      const roleSel = h('select', { class: 'inline', 'aria-label': `${d.name} 的角色`, disabled: !active || mine },
        Object.entries(ROLE).map(([v, label]) => h('option', { value: v, selected: d.role === v, text: label })));
      const bindSel = h('select', { class: 'inline', 'aria-label': `${d.name} 綁定的駕駛人`, disabled: !active || d.role !== 'driver' },
        h('option', { value: '', text: '不綁定' }),
        drivers.map((x) => h('option', { value: x.uuid, selected: d.driverBinding && d.driverBinding.driverUuid === x.uuid, text: x.name })),
        d.driverBinding && !drivers.some((x) => x.uuid === d.driverBinding.driverUuid)
          ? h('option', { value: d.driverBinding.driverUuid, selected: true, text: `${d.driverBinding.driverName}（已不在駕駛人清單）` }) : null);
      roleSel.addEventListener('change', () => {
        if (roleSel.value === 'admin' && !window.confirm(`要把「${d.name}」設為管理員嗎？管理員可以讀寫全部資料、管理裝置與配對碼。`)) {
          roleSel.value = d.role;
          return;
        }
        patchDevice(d, { role: roleSel.value });
      });
      bindSel.addEventListener('change', () => {
        const x = drivers.find((v) => v.uuid === bindSel.value);
        patchDevice(d, { driverBinding: x ? { driverUuid: x.uuid, driverName: x.name } : null });
      });
      const statusChip = d.revokedAt !== null ? h('span', { class: 'chip', text: '已解除配對' })
        : active ? h('span', { class: 'chip ok', text: '使用中' }) : h('span', { class: 'chip warn', text: '權杖已過期' });
      const bound = d.driverBinding && driverById(d.driverBinding.driverUuid);
      const webLogin = d.webSession === 'remember' ? '記住瀏覽器' : d.webSession === 'session' ? '不記住瀏覽器'
        : d.platform === 'web' ? '舊的登入方式' : null;
      return h('tr', { class: active ? null : 'dim' },
        h('td', null, h('div', { text: d.name }),
          h('div', { class: 'muted', text: [PLATFORM[d.platform] || d.platform, webLogin, shortId(d.deviceId)].filter(Boolean).join('・') }),
          h('div', { class: 'muted small', text: `配對 ${fmtDate(d.pairedAt)}` }),
          d.sessionUntil && active ? h('div', { class: 'muted', text: `登入期限 ${fmtTime(d.sessionUntil)}` }) : null,
          mine ? h('span', { class: 'chip accent', text: '這個瀏覽器' }) : null),
        h('td', null, roleSel),
        h('td', null, bindSel, bound ? h('div', null, recordLink('driver', bound.id, '駕駛人資料')) : null),
        h('td', { class: 'nowrap' }, h('div', { title: fmtTime(d.lastSeenAt), text: fmtAgo(d.lastSeenAt) }),
          d.lastSyncAt ? h('div', { class: 'muted small', title: fmtTime(d.lastSyncAt), text: `同步 ${fmtAgo(d.lastSyncAt)}` }) : null,
          d.lastWriteAt ? h('div', { class: 'muted small', title: fmtTime(d.lastWriteAt), text: `寫入 ${fmtAgo(d.lastWriteAt)}` }) : null),
        h('td', null, clientCell(d)),
        h('td', null, statusChip),
        h('td', { class: 'nowrap' }, h('div', null, h('a', { href: hashFor('trips', new URLSearchParams({ deviceId: d.deviceId })), class: 'small', text: '建立的車趟' })),
          d.revokedAt === null && !mine
          ? h('button', { class: 'btn danger small', type: 'button', text: '解除配對', onclick: () => unpairDevice(d) }) : null));
    });
    const toggle = h('input', { type: 'checkbox', id: 'show-revoked', checked: state.showRevoked });
    toggle.addEventListener('change', () => {
      state.showRevoked = toggle.checked;
      renderRoute();
    });
    clear(panel).append(card('裝置', '配對到這台主機的 App 與瀏覽器（主機沒有使用者帳號，角色屬於裝置）。角色與綁定的駕駛人改了之後，該裝置下次同步時生效；解除配對後它就不能再連線，網頁管理的登入也立即失效。「最近連線」App 每小時、網頁管理與同步時間每 5 分鐘更新一次。App 8.1 以前不會回報版本，顯示「未知版本」。',
      h('div', { class: 'row' }, h('label', { class: 'check', for: 'show-revoked' }, toggle, '顯示已解除配對的裝置'), h('span', { class: 'spacer' }), refreshButton()),
      table(['裝置', '角色', '綁定駕駛人', '最近連線', 'App 版本', '狀態', ''], rows, '還沒有配對的裝置。')));
  }

  /** App 版本與相容性：舊版 App 不回報時明確顯示未知。 */
  function clientCell(d) {
    if (d.platform === 'web') return h('span', { class: 'muted', text: '—' });
    const [label, kind] = COMPAT[d.compatibility] || COMPAT.unknown;
    return [d.client ? h('div', { class: 'mono', text: d.client.version }) : null,
      d.client && d.client.os ? h('div', { class: 'muted small', text: osText(d.client.os) }) : null,
      h('span', { class: ('chip ' + kind).trim(), text: label })];
  }
  const osText = (os) => {
    const [name, version] = os.split(' ');
    return `${PLATFORM[name] || name} ${version || ''}`.trim();
  };

  async function patchDevice(d, body) {
    try {
      await call('PATCH', 'admin/devices/' + encodeURIComponent(d.deviceId), body);
      toast('已更新', 'ok');
    } catch (e) {
      if (e.status === 401) return;
      toast(e.code === 'last_admin' ? '最後一位可以使用的管理員不能降級。' : e.message);
    }
    state.devices = null;
    renderRoute();
  }

  async function unpairDevice(d) {
    if (!window.confirm(`要解除「${d.name}」的配對嗎？那台裝置之後要重新以配對碼加入。${d.role === 'admin' ? '它建立、還沒有使用的配對碼也會失效。' : ''}`)) return;
    try {
      await call('DELETE', 'admin/devices/' + encodeURIComponent(d.deviceId));
      toast('已解除配對', 'ok');
    } catch (e) {
      if (e.status === 401) return;
      toast(e.code === 'last_admin' ? '最後一位可以使用的管理員不能解除配對。' : e.message);
    }
    state.devices = null;
    renderRoute();
  }

  function refreshButton() {
    return h('button', { class: 'btn ghost small', type: 'button', text: '重新整理', onclick: () => { invalidate(); renderRoute(); } });
  }

  // ───────── 配對碼 ─────────

  const loadCodes = async () => (state.codes = (await call('GET', 'admin/pairing-codes')).codes);

  async function viewCodes(panel) {
    const [codes] = await Promise.all([loadCodes(), ensureDrivers()]);
    const drivers = (state.drivers || []).filter((d) => d.payload).map((d) => ({ uuid: d.id, name: d.payload.name }));
    const preset = state.codePreset || 'driver';
    state.codePreset = null;

    const role = h('select', { id: 'code-role' }, Object.entries(ROLE).map(([v, label]) => h('option', { value: v, selected: v === preset, text: label })));
    const bind = h('select', { id: 'code-binding' }, h('option', { value: '', text: '不綁定' }), drivers.map((x) => h('option', { value: x.uuid, text: x.name })));
    const label = h('input', { type: 'text', id: 'code-label', maxlength: '100', placeholder: '例如：王小明的手機' });
    const ttl = h('select', { id: 'code-ttl' }, TTL_OPTIONS.map(([v, t]) => h('option', { value: String(v), selected: v === 1440, text: t })));
    const bindField = h('div', { class: 'field' }, h('label', { for: 'code-binding', text: '綁定的駕駛人' }), bind,
      h('span', { class: 'hint', text: drivers.length ? '駕駛只會收到這位駕駛人的車趟與巡檢。' : '還沒有駕駛人資料；可以先不綁定，之後在「裝置」設定。' }));
    const syncBind = () => {
      bindField.hidden = role.value !== 'driver';
    };
    role.addEventListener('change', syncBind);
    syncBind();
    const result = h('div');
    const submit = h('button', { class: 'btn', type: 'submit', text: '建立配對碼' });
    const form = h('form', { class: 'stack', novalidate: true },
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { for: 'code-role', text: '角色' }), role),
        bindField,
        h('div', { class: 'field' }, h('label', { for: 'code-label', text: '標籤（選填）' }), label),
        h('div', { class: 'field' }, h('label', { for: 'code-ttl', text: '有效期限' }), ttl)),
      h('div', { class: 'row' }, submit),
      result);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (role.value === 'admin' && !window.confirm('要建立「管理員」配對碼嗎？用這組碼配對的裝置可以讀寫全部資料、管理裝置與配對碼。')) return;
      submit.disabled = true;
      const x = drivers.find((v) => v.uuid === bind.value);
      const body = { role: role.value, label: label.value.trim(), ttlMinutes: Number(ttl.value) };
      if (role.value === 'driver' && x) body.driverBinding = { driverUuid: x.uuid, driverName: x.name };
      try {
        const r = await call('POST', 'admin/pairing-codes', body);
        renderCodeList(listHost, await loadCodes());
        const shown = formatCode(r.code);
        clear(result).append(h('div', { class: 'newcode', role: 'status' },
          h('div', { class: 'muted', text: `${ROLE[r.role]}${r.driverBinding ? `・${r.driverBinding.driverName}` : ''}${r.label ? `・${r.label}` : ''}` }),
          h('div', { class: 'code', text: shown }),
          h('p', { text: `這組配對碼只會顯示這一次，${fmtTime(r.expiresAt)} 前有效，只能使用一次。` }),
          h('p', { class: 'muted', text: `在 App 的「設定 › 使用模式 › 連線到自訂主機」輸入主機網址 ${location.origin + BASE} 與這組配對碼；或在另一個瀏覽器開啟這個管理網址登入。` }),
          h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', text: '複製配對碼', onclick: () => copy(shown) }))));
        label.value = '';
      } catch (e) {
        if (e.status !== 401) clear(result).append(banner('error', e.message));
      }
      submit.disabled = false;
    });

    const listHost = h('div');
    renderCodeList(listHost, codes);
    clear(panel).append(
      card('建立配對碼', '新的 App 或瀏覽器用配對碼加入這台主機；角色由配對碼決定。', form),
      card('有效的配對碼', '還沒使用、也還沒過期的配對碼（配對碼本身只在建立時顯示）。', listHost));
  }

  function renderCodeList(host, codes) {
    const rows = codes.map((c) => h('tr', null,
      h('td', { text: text(c.label) }),
      h('td', { text: ROLE[c.role] || c.role }),
      h('td', { text: c.driverBinding ? c.driverBinding.driverName : '—' }),
      h('td', { class: 'num', text: fmtTime(c.createdAt) }),
      h('td', { class: 'num', text: fmtTime(c.expiresAt) }),
      h('td', null, h('button', {
        class: 'btn danger small', type: 'button', text: '撤銷',
        onclick: async () => {
          if (!window.confirm('要撤銷這組配對碼嗎？')) return;
          try {
            await call('DELETE', 'admin/pairing-codes/' + encodeURIComponent(c.id));
            toast('已撤銷', 'ok');
            renderCodeList(host, await loadCodes());
          } catch (e) {
            if (e.status !== 401) toast(e.message);
          }
        },
      }))));
    clear(host).append(table(['標籤', '角色', '綁定駕駛人', '建立時間', '到期時間', ''], rows, '目前沒有有效的配對碼。'));
  }

  // ───────── 即時位置 ─────────

  async function viewLocations(panel) {
    const host = h('div');
    const render = async () => {
      const { locations } = await call('GET', 'locations');
      const rows = locations
        .sort((a, b) => b.timestamp - a.timestamp)
        .map((l) => {
          const lat = Number(l.latitude).toFixed(5);
          const lon = Number(l.longitude).toFixed(5);
          const speed = typeof l.speed === 'number' && l.speed >= 0 ? `${Math.round(l.speed * 3.6)} km/h` : '—';
          return h('tr', null,
            h('td', null, recordLink('trip', l.tripUUID, text(l.plateNumber))),
            h('td', { text: text(l.deviceName) }),
            h('td', null, h('a', {
              href: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`, target: '_blank', rel: 'noopener noreferrer',
              class: 'mono', text: `${lat}, ${lon}`,
            })),
            h('td', { class: 'num', text: speed }),
            h('td', { class: 'nowrap', title: fmtTime(appleMs(l.timestamp)), text: fmtAgo(appleMs(l.timestamp)) }),
            h('td', null, l.stale ? h('span', { class: 'chip warn', text: '超過 5 分鐘沒有更新' }) : h('span', { class: 'chip ok', text: '更新中' })));
        });
      clear(host).append(table(['車牌', '裝置', '位置（另開地圖）', '速度', '最後回報', '狀態'], rows,
        '目前沒有出車中的即時位置。駕駛出車並在 App 開啟位置回報後，會顯示在這裡。'));
    };
    await render();
    clear(panel).append(card('即時位置', '出車中的車輛最近一次回報的位置，每 20 秒自動更新；回車後或 30 分鐘沒有回報就會移除。',
      h('div', { class: 'row end' }, refreshButton()), host));
    if (!panel.isConnected) return;
    timers.push(setInterval(() => {
      if (document.visibilityState === 'visible') render().catch(() => {});
    }, 20000));
  }

  // ───────── 報表 ─────────

  const PERIODS = [['thisMonth', '本月'], ['lastMonth', '上個月'], ['last30', '最近 30 天'], ['thisYear', '今年'], ['custom', '自訂']];

  function periodRange(kind, query) {
    const now = new Date();
    const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    switch (kind) {
      case 'lastMonth':
        return [ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), ymd(new Date(now.getFullYear(), now.getMonth(), 0))];
      case 'last30':
        return [ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29)), ymd(now)];
      case 'thisYear':
        return [`${now.getFullYear()}-01-01`, `${now.getFullYear()}-12-31`];
      case 'custom': {
        const f = query.get('from');
        const t = query.get('to');
        if (f && t && ISO_DATE.test(f) && ISO_DATE.test(t)) return [f, t];
        return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), ymd(now)];
      }
      default:
        return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
    }
  }

  async function viewReports(panel, query) {
    await Promise.all([ensureVehicles(), ensureDrivers()]);
    const kind = PERIODS.some(([k]) => k === query.get('period')) ? query.get('period') : 'thisMonth';
    const [fromDate, toDate] = periodRange(kind, query);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const params = new URLSearchParams({ from: String(dayStartMs(fromDate)), to: String(dayStartMs(toDate, 1)), tz });
    for (const k of ['plate', 'driverId', 'costCenter']) {
      const v = query.get(k);
      if (v !== null && (v !== '' || k === 'costCenter' && query.has('cc'))) params.set(k, v);
    }
    const s = await call('GET', 'admin/reports/summary?' + params);

    const go = (changes) => {
      const q = new URLSearchParams(query);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === undefined || v === '') q.delete(k);
        else q.set(k, String(v));
      }
      navigate(hashFor('reports', q));
    };
    const periodSel = h('select', { id: 'r-period' }, PERIODS.map(([k, label]) => h('option', { value: k, selected: k === kind, text: label })));
    const fromInput = h('input', { type: 'date', id: 'r-from', value: fromDate });
    const toInput = h('input', { type: 'date', id: 'r-to', value: toDate });
    const plateSel = h('select', { id: 'r-plate' }, h('option', { value: '', text: '全部車輛' }),
      (state.vehicles || []).filter((v) => v.payload).map((v) => h('option', { value: v.payload.plateNumber, selected: query.get('plate') === v.payload.plateNumber, text: v.payload.plateNumber })));
    const driverSel = h('select', { id: 'r-driver' }, h('option', { value: '', text: '全部駕駛人' }),
      (state.drivers || []).filter((d) => d.payload).map((d) => h('option', { value: d.id, selected: query.get('driverId') === d.id, text: d.payload.name })));
    const customFields = [h('div', { class: 'field' }, h('label', { for: 'r-from', text: '從' }), fromInput), h('div', { class: 'field' }, h('label', { for: 'r-to', text: '到' }), toInput)];
    const syncCustom = () => customFields.forEach((f) => { f.hidden = periodSel.value !== 'custom'; });
    periodSel.addEventListener('change', syncCustom);
    syncCustom();
    const form = h('form', { class: 'filters' },
      h('div', { class: 'field' }, h('label', { for: 'r-period', text: '期間' }), periodSel), customFields,
      h('div', { class: 'field' }, h('label', { for: 'r-plate', text: '車輛' }), plateSel),
      h('div', { class: 'field' }, h('label', { for: 'r-driver', text: '駕駛人' }), driverSel),
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'submit', text: '產生報表' })));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      go({ period: periodSel.value, from: periodSel.value === 'custom' ? fromInput.value : null, to: periodSel.value === 'custom' ? toInput.value : null,
        plate: plateSel.value, driverId: driverSel.value });
    });

    const x = s.totals;
    const kpi = (k, v, note) => h('div', { class: 'stat' }, h('div', { class: 'k', text: k }), h('div', { class: 'v', text: v }), note ? h('div', { class: 'muted small', text: note }) : null);
    const kpis = h('div', { class: 'kpis' },
      kpi('車趟', fmtNum(x.trips, 0)), kpi('里程', fmtNum(x.distance, 1) + ' km'), kpi('加油量', fmtNum(x.fuel, 1)),
      kpi('費用合計', fmtNum(x.totalCost, 0), `車趟 ${fmtNum(x.tripCost, 0)}・保養 ${fmtNum(x.maintenanceCost, 0)}・工單 ${fmtNum(x.workOrderCost, 0)}`),
      kpi('每公里成本', x.costPerKm === null ? '—' : fmtNum(x.costPerKm, 2)), kpi('稼動率', x.utilization === null ? '—' : fmtNum(x.utilization, 1) + '%', `${s.period.days} 天`),
      kpi('保養／工單／巡檢', `${x.maintenanceCount}／${x.workOrderCount}／${x.inspectionCount}`, x.inspectionDefects ? `${x.inspectionDefects} 筆巡檢有缺陷` : null));
    const maxDaily = Math.max(1, ...s.daily.map((d) => d.distance));
    const vRows = s.vehicles.filter((v) => v.trips > 0 || v.vehicleId).map((v) => h('tr', null,
      h('td', null, v.vehicleId ? recordLink('vehicle', v.vehicleId, v.plate) : (v.plate || '（未指定車輛）')),
      h('td', { class: 'num', text: fmtNum(v.trips, 0) }), h('td', { class: 'num', text: fmtNum(v.distance, 1) }),
      h('td', { class: 'num', text: fmtNum(v.tripCost, 0) }), h('td', { class: 'num opt', text: fmtNum(v.maintenanceCost + v.workOrderCost, 0) }),
      h('td', { class: 'num', text: v.utilization === null ? '—' : fmtNum(v.utilization, 1) + '%' })));
    const dRows = s.drivers.map((d) => h('tr', null,
      h('td', null, d.driverId ? recordLink('driver', d.driverId, d.name || '（未填）') : (d.name || '（未填）')),
      h('td', { class: 'num', text: fmtNum(d.trips, 0) }), h('td', { class: 'num', text: fmtNum(d.distance, 1) }), h('td', { class: 'num', text: fmtNum(d.tripCost, 0) })));
    const cRows = s.costCenters.map((c) => h('tr', null, h('td', { text: c.costCenter || '（未指定）' }),
      h('td', { class: 'num', text: fmtNum(c.trips, 0) }), h('td', { class: 'num', text: fmtNum(c.distance, 1) }), h('td', { class: 'num', text: fmtNum(c.tripCost, 0) })));
    const dayRows = s.daily.map((d) => h('tr', null, h('td', { class: 'num', text: d.date }), h('td', { class: 'num', text: fmtNum(d.trips, 0) }),
      h('td', { class: 'num', text: fmtNum(d.distance, 1) }), h('td', { class: 'barcell opt' }, h('div', { class: 'bar', style: `width:${Math.round((d.distance / maxDaily) * 100)}%` }))));
    const downloads = h('div', { class: 'row' }, [['trips', '車趟'], ['maintenance', '保養'], ['workOrders', '工單'], ['inspections', '巡檢']].map(([k, label]) =>
      h('button', { class: 'btn ghost small', type: 'button', text: `${label} CSV`, onclick: (ev) => downloadCsv(`admin/reports/export?kind=${k}&${params}`, ev.currentTarget) })));
    clear(panel).append(
      card('報表', `依 App 的報表規則即時計算：只算已回車的車趟、依出車時間落在期間內；日期以這台電腦的時區（${tz}）計算。單趟車趟的內容請看車趟詳情。`, form),
      card(`${s.period.firstDay} 到 ${s.period.lastDay}`, null, kpis, downloads),
      card('依車輛', '車輛使用情況：稼動率是有出車的天數比例。', table(['車輛', '車趟', '里程 (km)', '車趟費用', '保養＋工單', '稼動率'], vRows, '這段期間沒有車趟。')),
      card('依駕駛人', null, table(['駕駛人', '車趟', '里程 (km)', '費用'], dRows, '這段期間沒有車趟。')),
      card('依成本中心', null, table(['成本中心', '車趟', '里程 (km)', '費用'], cRows, '這段期間沒有車趟。')),
      card('每日里程', null, table(['日期', '車趟', '里程 (km)', ''], dayRows, '這段期間沒有車趟。')));
  }

  /** 下載 CSV（以 fetch 取得後存檔，檔名依主機的 Content-Disposition）。 */
  async function downloadCsv(path, button, retry = true) {
    if (button) button.disabled = true;
    try {
      const res = await fetch(API + path, { headers: { Accept: 'text/csv' }, cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) {
        let msg = `主機回應錯誤（HTTP ${res.status}）`;
        let code = '';
        try {
          const { error } = await res.json();
          msg = error.message || msg;
          code = error.code;
        } catch {
          /* 不是 JSON */
        }
        if (code === 'reauth_required' && retry && (await verifyIdentity())) {
          await downloadCsv(path, button, false);
          return;
        }
        if (res.status === 401) expire();
        throw new Error(msg);
      }
      const disposition = res.headers.get('Content-Disposition') || '';
      const m = /filename\*=UTF-8''([^;]+)/.exec(disposition);
      let name = 'FleetDispatch.csv';
      try {
        if (m) name = decodeURIComponent(m[1]);
      } catch {
        /* 用預設檔名 */
      }
      const url = URL.createObjectURL(await res.blob());
      const a = h('a', { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      toast(e.message || String(e));
    }
    if (button) button.disabled = false;
  }

  // ───────── 修改歷史與稽核 ─────────

  async function viewHistory(panel, query) {
    const entitySel = h('select', { id: 'h-entity' }, h('option', { value: '', text: '全部' }),
      Object.entries(ENTITY).map(([k, label]) => h('option', { value: k, selected: query.get('entity') === k, text: label })));
    const outcomeSel = h('select', { id: 'h-outcome' }, [['', '全部'], ['applied', '已套用'], ['notApplied', '沒有套用（拒絕、衝突、略過）']]
      .map(([v, label]) => h('option', { value: v, selected: (query.get('outcome') || '') === v, text: label })));
    const sourceSel = h('select', { id: 'h-source' }, h('option', { value: '', text: '全部' }),
      Object.entries(SOURCE).map(([k, label]) => h('option', { value: k, selected: query.get('source') === k, text: label })));
    const form = h('form', { class: 'filters' },
      h('div', { class: 'field' }, h('label', { for: 'h-entity', text: '資料' }), entitySel),
      h('div', { class: 'field' }, h('label', { for: 'h-outcome', text: '結果' }), outcomeSel),
      h('div', { class: 'field' }, h('label', { for: 'h-source', text: '來源' }), sourceSel),
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'submit', text: '套用' })));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const q = new URLSearchParams();
      if (entitySel.value) q.set('entity', entitySel.value);
      if (outcomeSel.value) q.set('outcome', outcomeSel.value);
      if (sourceSel.value) q.set('source', sourceSel.value);
      navigate(hashFor('history', q));
    });
    const host = h('div');
    clear(panel).append(card('修改前後歷史', '主機上每一次寫入的修改前後內容、來源與原因（新的在前）；App 的修改沒有套用時也留下摘要。點一筆的「查看差異」比較內容，資料的詳情頁可以比較任兩個版本。',
      subtabs('history'), form, host));
    await renderHistory(host, { entity: query.get('entity') || null, outcome: query.get('outcome') || null, source: query.get('source') || null }, false);
  }

  /** 稽核紀錄可以篩選的動作（1.3.0）：[值, 標題]，值是 `<種類>:<動作>`。 */
  const AUDIT_ACTIONS = [
    ['data:create', '新增資料'], ['data:update', '修改資料'], ['data:delete', '刪除資料'], [':view-pii', '查看個資'],
    ['device:web-login', '登入網頁管理'], ['device:pair', '配對裝置'], ['device:update', '變更角色或綁定'], ['device:revoke', '解除配對'],
    ['device:unpair', '自行解除配對（登出）'], ['device:web-revoke', '撤銷網頁登入'], ['device:web-revoke-all', '撤銷其他網頁登入'],
    ['pairingCode:create', '建立配對碼'], ['pairingCode:delete', '撤銷配對碼'], ['server:rename', '變更主機名稱'], ['audit:export', '匯出稽核紀錄'],
    ['server:upgrade', '升級資料表'], ['server:backup', '備份資料庫'], ['server:restore', '還原資料庫'], ['server:reset-admins', '以維護指令撤銷所有管理員'],
    ['device:web-upgrade', '網頁登入改用 Cookie'], ['device:denied', '權限不足的請求'], ['report:export', '匯出報表'], ['totp:enable', '啟用兩步驟驗證'], ['totp:disable', '停用兩步驟驗證'],
    ['totp:create', '新增驗證器'], ['totp:delete', '移除驗證器'], ['totp:recovery-new', '重新產生恢復碼'], ['totp:verify', '重新驗證'],
  ];

  async function viewAudit(panel, query) {
    const devices = await ensureDevices(true);
    const actionSel = h('select', { id: 'a-action' }, h('option', { value: '', text: '全部' }),
      AUDIT_ACTIONS.map(([v, label]) => h('option', { value: v, selected: query.get('action') === v, text: label })));
    const deviceSel = h('select', { id: 'a-device' }, h('option', { value: '', text: '全部' }),
      [...devices].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant')).map((d) => h('option', { value: d.deviceId, selected: query.get('deviceId') === d.deviceId, text: `${d.name}（${shortId(d.deviceId)}）` })));
    const outcomeSel = h('select', { id: 'a-outcome' }, [['', '全部'], ['ok', '成功'], ['failed', '失敗']]
      .map(([v, label]) => h('option', { value: v, selected: (query.get('outcome') || '') === v, text: label })));
    const day = (key) => (ISO_DATE.test(query.get(key) || '') ? query.get(key) : '');
    const fromInput = h('input', { type: 'date', id: 'a-from', value: day('from') });
    const toInput = h('input', { type: 'date', id: 'a-to', value: day('to') });
    const filters = new URLSearchParams();
    const [entity, operation] = (query.get('action') || ':').split(':');
    if (entity) filters.set('entity', entity);
    if (operation) filters.set('operation', operation);
    for (const k of ['deviceId', 'outcome']) if (query.get(k)) filters.set(k, query.get(k));
    if (day('from')) filters.set('from', String(dayStartMs(day('from'))));
    if (day('to')) filters.set('to', String(dayStartMs(day('to'), 1)));
    const active = ['action', 'deviceId', 'outcome', 'from', 'to'].some((k) => query.get(k));
    const form = h('form', { class: 'filters' },
      h('div', { class: 'field' }, h('label', { for: 'a-action', text: '動作' }), actionSel),
      h('div', { class: 'field' }, h('label', { for: 'a-device', text: '操作者' }), deviceSel),
      h('div', { class: 'field' }, h('label', { for: 'a-outcome', text: '結果' }), outcomeSel),
      h('div', { class: 'field' }, h('label', { for: 'a-from', text: '開始日期' }), fromInput),
      h('div', { class: 'field' }, h('label', { for: 'a-to', text: '結束日期' }), toInput),
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'submit', text: '套用' }),
        active ? h('button', { class: 'btn ghost small', type: 'button', text: '清除', onclick: () => navigate('#audit') }) : null));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (fromInput.value && toInput.value && toInput.value < fromInput.value) {
        toast('結束日期不能早於開始日期。');
        return;
      }
      const q = new URLSearchParams();
      for (const [k, v] of [['action', actionSel.value], ['deviceId', deviceSel.value], ['outcome', outcomeSel.value], ['from', fromInput.value], ['to', toInput.value]]) if (v) q.set(k, v);
      navigate(hashFor('audit', q));
    });
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const download = h('button', { class: 'btn ghost small', type: 'button', text: '匯出 CSV',
      onclick: (ev) => downloadCsv(`admin/audit/export?${new URLSearchParams([...filters, ['tz', tz]])}`, ev.currentTarget) });
    const tbody = h('tbody');
    const list = h('table', null, h('thead', null, h('tr', null, ['時間', '裝置', '動作', '資料', '摘要'].map((t) => h('th', { scope: 'col', text: t })))), tbody);
    const more = h('button', { class: 'btn ghost small', type: 'button', text: '載入更多' });
    let next = null;
    const append = async () => {
      const r = await call('GET', `admin/audit?${new URLSearchParams([...filters, ['limit', '100'], ...(next ? [['before', String(next)]] : [])])}`);
      for (const a of r.entries) {
        tbody.append(h('tr', null,
          h('td', { class: 'num', text: fmtTime(a.at) }),
          h('td', { text: text(a.deviceName) }),
          h('td', { class: 'nowrap' }, auditAction(a), a.outcome === 'failed' ? [' ', h('span', { class: 'chip danger', text: '失敗' })] : null),
          h('td', null, ENTITY[a.entity] && a.entityId ? recordLink(a.entity, a.entityId, shortId(a.entityId)) : h('span', { class: 'mono', text: shortId(a.entityId) || '—' })),
          h('td', { class: 'clip', text: describe(a.entity, a.summary) })));
      }
      next = r.next;
      more.hidden = !next;
      if (!tbody.firstChild) tbody.append(h('tr', null, h('td', { class: 'empty', colspan: '5', text: active ? '沒有符合條件的稽核紀錄。' : '還沒有任何稽核紀錄。' })));
      labelCells(list);
    };
    more.addEventListener('click', async () => {
      more.disabled = true;
      try {
        await append();
      } catch (e) {
        if (e.status !== 401) toast(e.message);
      }
      more.disabled = false;
    });
    await append();
    clear(panel).append(card('稽核紀錄', '誰在什麼時候新增、修改或刪除了哪一筆資料，以及配對、登入、角色、配對碼、主機名稱、查看個資等管理操作（最新的在最上面），包含失敗的登入與配對。稽核紀錄不含駕駛人的個資、權杖與配對碼；匯出的檔案另外省略行程內容。',
      subtabs('audit'), form, h('div', { class: 'row end' }, download),
      h('div', { class: 'tablewrap' }, list),
      h('div', { class: 'row' }, more)));
  }

  /** 管理操作（1.2.0）的動作名稱。 */
  const ADMIN_ACTION = {
    'device:pair': '配對裝置', 'device:web-login': '登入網頁管理', 'device:web-upgrade': '網頁登入改用 Cookie', 'device:unpair': '自行解除配對（登出）',
    'device:update': '變更裝置的角色或綁定', 'device:revoke': '解除裝置的配對', 'pairingCode:create': '建立配對碼', 'pairingCode:delete': '撤銷配對碼',
    'server:rename': '變更主機名稱', 'server:upgrade': '升級資料表', 'server:backup': '備份資料庫', 'server:restore': '還原資料庫', 'server:reset-admins': '以維護指令撤銷所有管理員', 'device:web-revoke': '撤銷網頁登入', 'device:web-revoke-all': '撤銷其他網頁登入', 'audit:export': '匯出稽核紀錄',
    'device:denied': '權限不足的請求', 'report:export': '匯出報表', 'totp:enable': '啟用兩步驟驗證', 'totp:disable': '停用兩步驟驗證',
    'totp:create': '新增驗證器', 'totp:delete': '移除驗證器', 'totp:recovery-new': '重新產生恢復碼', 'totp:verify': '重新驗證（敏感操作）',
  };

  function auditAction(a) {
    if (a.operation === 'view-pii') return '查看個資';
    return ADMIN_ACTION[`${a.entity}:${a.operation}`] || `${OPERATION[a.operation] || a.operation}${ENTITY[a.entity] || AUDIT_ENTITY[a.entity] || a.entity}`;
  }

  // ───────── 主機設定 ─────────

  async function viewSettings(panel) {
    const name = h('input', { type: 'text', id: 'server-name', maxlength: '100', required: true, value: state.info.name });
    const save = h('button', { class: 'btn', type: 'submit', text: '儲存' });
    const form = h('form', { class: 'stack', novalidate: true },
      h('div', { class: 'field' }, h('label', { for: 'server-name', text: '主機名稱' }), name,
        h('span', { class: 'hint', text: 'App 的配對主機頁與這個網頁會顯示這個名稱。' })),
      h('div', { class: 'row' }, save));
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const v = name.value.trim();
      if (!v) return;
      save.disabled = true;
      try {
        state.info = await call('PATCH', 'admin/server', { name: v });
        document.title = `${state.info.name}｜FleetDispatch Server 管理`;
        toast('已儲存', 'ok');
        renderConsole();
        return;
      } catch (e) {
        if (e.status !== 401) toast(e.message);
      }
      save.disabled = false;
    });
    const presets = await call('GET', 'admin/records?entity=preset&limit=5');
    const me = state.me;
    const info = state.info;
    clear(panel).append(
      card('主機設定', null, subtabs('settings')),
      card('主機名稱', null, form),
      card('派車預設值', 'App 出車時帶入的起點、目的地、任務與公司名稱（報表封面）。',
        presets.records.length ? h('ul', null, presets.records.map((r) => h('li', null, recordLink('preset', r.id, titleOf('preset', r.payload)))))
          : h('p', { class: 'muted', text: '還沒有派車預設值（在 App 的設定建立後會同步到這裡）。' })),
      card('主機資訊', null, h('dl', { class: 'facts' },
        h('dt', { text: '主機版本' }), h('dd', { class: 'mono', text: info.serverVersion }),
        h('dt', { text: '資料表版本' }), h('dd', { class: 'mono', text: String(info.schemaVersion ?? '—') }),
        h('dt', { text: '能力' }), h('dd', { class: 'mono', text: (info.features || []).join('、') }),
        h('dt', { text: '部署方式' }), h('dd', { text: VARIANT[info.variant] || info.variant }))),
      card('這個瀏覽器', '這個瀏覽器以管理員的身分配對到主機；登入資料由主機以 HttpOnly Cookie 保存（網頁的程式讀不到）。登出會解除配對。', h('dl', { class: 'facts' },
        h('dt', { text: '名稱' }), h('dd', { text: me.deviceName }),
        h('dt', { text: '裝置 ID' }), h('dd', { class: 'mono', text: me.deviceId }),
        h('dt', { text: '登入方式' }), h('dd', { text: me.web && me.web.remember
          ? '記住這個瀏覽器：30 天沒有使用或登入 90 天後需要重新登入' : '不記住：關閉瀏覽器、閒置 2 小時或登入 12 小時後需要重新登入' }),
        h('dt', { text: '目前有效到' }), h('dd', { text: `${fmtTime(me.tokenExpiresAt)}（使用時延長，最晚到登入期限）` }),
        me.web ? h('dt', { text: '登入期限' }) : null, me.web ? h('dd', { text: fmtTime(me.web.sessionUntil) }) : null),
        h('div', { class: 'row' }, h('button', { class: 'btn danger', type: 'button', text: '登出並解除配對', onclick: logout }))),
      card('網頁管理的網址', '首頁不會顯示管理頁面；請記下這個網址（可以加入書籤），不要公開分享。',
        h('p', { class: 'mono', text: location.origin + BASE + ADMIN })));
  }

  // ───────── 主機健康（1.3.0） ─────────

  async function viewHealth(panel) {
    const r = await call('GET', 'admin/health');
    const SEVERITY = { error: ['需要處理', 'danger'], warning: ['注意', 'warn'], info: ['提醒', 'accent'] };
    const issues = r.issues.map((i) => {
      const [title, hint, href, link] = HEALTH_ISSUE[i.code] || [i.code, ''];
      const [label, kind] = SEVERITY[i.severity] || SEVERITY.info;
      return h('li', null, h('span', { class: 'chip ' + kind, text: label }),
        h('div', null, h('strong', { text: i.count > 1 ? `${title}（${fmtNum(i.count, 0)}）` : title }), h('div', { class: 'muted small', text: hint }),
          href ? h('a', { href, class: 'small', text: link }) : null));
    });
    const stat = (k, v) => h('div', { class: 'stat' }, h('div', { class: 'k', text: k }), h('div', { class: 'v', text: fmtNum(v, 0) }));
    const facts = (...pairs) => h('dl', { class: 'facts' }, pairs.map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]));
    const d = r.devices;
    const s = r.sync.last24h;
    clear(panel).append(
      card('主機健康', '這台主機的版本、資料量、同步與異常。這一頁只讀取，不會修改任何資料。', subtabs('health'),
        issues.length ? h('ul', { class: 'checks' }, issues) : banner('info', '沒有發現異常'),
        h('div', { class: 'row end' }, h('span', { class: 'muted small', text: `檢查時間 ${fmtTime(r.time)}` }), refreshButton())),
      card('版本', null, facts(
        ['主機版本', r.server.serverVersion], ['部署方式', VARIANT[r.server.variant] || r.server.variant], ['執行環境', r.server.runtime],
        ['資料庫', r.server.database], ['資料表版本', `${r.server.schemaVersion}（這個版本需要 ${r.server.expectedSchemaVersion}）`],
        ['連線', `${r.security.https ? 'HTTPS' : 'HTTP（沒有加密）'}${r.security.requireHttps ? '，只接受 HTTPS' : ''}`],
        ['建立日期', fmtDate(r.server.createdAt)], ['修改歷史保留', r.server.historyRetentionDays ? `${r.server.historyRetentionDays} 天` : '不自動刪除'])),
      card('同步', null, h('div', { class: 'stats' }, stat('24 小時套用', s.applied), stat('版本衝突', s.conflict), stat('被拒絕', s.rejected), stat('略過', s.ignored)),
        facts(['最近一次寫入', fmtAgo(r.sync.lastWriteAt)], ['最近一次同步', fmtAgo(r.sync.lastSyncAt)], ['24 小時登入失敗', `${r.sync.failedLogins24h} 次`])),
      card('裝置', null, h('div', { class: 'stats' }, stat('有效裝置', d.active), stat('管理員', d.admins), stat('未知版本', d.unknown), stat('很久沒連線', d.stale)),
        h('div', { class: 'row end' }, h('a', { href: '#devices', class: 'small', text: '查看裝置' }))),
      card('資料量', null, table(['資料', '有效', '已刪除的紀錄'], r.data.records.map((x) => h('tr', null,
        h('td', { text: ENTITY[x.entity] || x.entity }), h('td', { class: 'num', text: fmtNum(x.live, 0) }), h('td', { class: 'num', text: fmtNum(x.deleted, 0) }))), '沒有資料。'),
        facts(['資料庫大小', fmtBytes(r.data.databaseBytes)], ['修改前後歷史', `${fmtNum(r.data.history, 0)} 筆`], ['稽核紀錄', `${fmtNum(r.data.audit, 0)} 筆`],
          ['已處理事件（保留 30 天）', `${fmtNum(r.data.processedEvents, 0)} 筆`], ['即時位置', `${fmtNum(r.data.locations, 0)} 筆`])));
  }

  // ───────── 網頁登入（1.3.0） ─────────

  async function viewSessions(panel) {
    const { sessions } = await call('GET', 'admin/web-sessions');
    const KIND = { remember: '記住瀏覽器', session: '不記住瀏覽器', legacy: '舊的登入方式' };
    const act = async (button, fn, message) => {
      button.disabled = true;
      try {
        const r = await fn();
        toast(typeof message === 'function' ? message(r) : message, 'ok');
      } catch (e) {
        if (e.status === 401) return;
        toast(e.message);
      }
      state.devices = null;
      renderRoute();
    };
    const rows = sessions.map((s) => h('tr', null,
      h('td', null, h('div', { text: s.name }), h('div', { class: 'muted small', text: KIND[s.kind] || s.kind }), s.current ? h('span', { class: 'chip accent', text: '這個瀏覽器' }) : null),
      h('td', { class: 'nowrap', title: fmtTime(s.lastSeenAt), text: fmtAgo(s.lastSeenAt) }),
      h('td', { class: 'num opt', text: fmtTime(s.signedInAt) }),
      h('td', { class: 'num', text: fmtTime(s.expiresAt) }),
      h('td', null, s.current ? h('button', { class: 'btn ghost small', type: 'button', text: '登出', onclick: logout })
        : h('button', { class: 'btn danger small', type: 'button', text: '撤銷', 'aria-label': `撤銷 ${s.name} 的登入`, onclick: (ev) => {
          const button = ev.currentTarget;
          if (window.confirm(`要撤銷「${s.name}」的登入嗎？那個瀏覽器會立即登出，要用新的管理員配對碼重新登入。`)) {
            act(button, () => call('DELETE', 'admin/web-sessions/' + encodeURIComponent(s.deviceId)), '已撤銷');
          }
        } }))));
    const others = sessions.filter((s) => !s.current).length;
    const all = h('button', { class: 'btn danger', type: 'button', text: '撤銷其他全部登入', disabled: others === 0, onclick: () => {
      if (window.confirm(`要撤銷其他 ${others} 個瀏覽器的登入嗎？手機、平板與電腦上的 App 不受影響。這些瀏覽器建立、還沒有使用的配對碼也會失效。`)) {
        act(all, () => call('POST', 'admin/web-sessions/revoke-others'), (r) => `已撤銷 ${r.revoked} 個登入`);
      }
    } });
    clear(panel).append(card('網頁登入', '目前登入網頁管理的瀏覽器。撤銷後那個瀏覽器立即登出；App 的配對不在這裡，請到「裝置」管理。看到不認得的登入時，請撤銷它並檢查稽核紀錄。',
      subtabs('sessions'), h('div', { class: 'row' }, h('span', { class: 'spacer' }), refreshButton()),
      table(['瀏覽器', '最近使用', '登入時間', '有效到', ''], rows, '目前沒有網頁登入。'), h('div', { class: 'row' }, all)));
  }

  async function viewTwoStep(panel) {
    const s = await call('GET', 'admin/totp');
    const refresh = () => renderRoute();
    /** 登記驗證器：掃描 QR Code → 輸入第一組驗證碼 → （第一個）保存恢復碼。 */
    const enroll = async (label, extra) => {
      const e = await call('POST', 'admin/totp/authenticators', { label, ...extra });
      const code = h('input', { type: 'text', id: 'enroll-code', class: 'code otp', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7', required: true, placeholder: '123456' });
      const status = h('div', { 'aria-live': 'polite' });
      const ok = h('button', { class: 'btn', type: 'submit', text: s.enabled ? '新增' : '啟用' });
      const form = h('form', { class: 'stack', novalidate: true },
        h('ol', { class: 'steps' },
          h('li', { text: '打開手機的驗證器 App（例如 Google Authenticator、Microsoft Authenticator、iPhone 的「密碼」），選擇新增並掃描這個 QR Code。' }),
          h('li', { text: '輸入 App 顯示的 6 位數驗證碼。' })),
        h('div', { class: 'enroll' }, qrSvg(e.uri),
          h('div', { class: 'field' }, h('span', { class: 'small', text: '無法掃描時，手動輸入這組密鑰（以時間為準）：' }), h('code', { class: 'secret', text: e.secret.replace(/(.{4})(?=.)/g, '$1 ') }), h('div', null, copyButton(e.secret, '複製密鑰')))),
        h('div', { class: 'field' }, h('label', { for: 'enroll-code', text: '驗證碼' }), code),
        status, h('div', { class: 'row' }, ok, h('button', { class: 'btn ghost', type: 'button', text: '取消', onclick: () => closeDialog() })));
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        ok.disabled = true;
        try {
          const r = await call('POST', `admin/totp/authenticators/${encodeURIComponent(e.id)}/confirm`, { totp: code.value });
          toast(s.enabled ? '已新增驗證器' : '已啟用兩步驟驗證', 'ok');
          if (r.recoveryCodes) await showRecoveryCodes(r.recoveryCodes);
          else closeDialog();
          refresh();
        } catch (err) {
          ok.disabled = false;
          clear(status).append(banner('error', err.message));
          code.select();
        }
      });
      showDialog('設定驗證器', form);
      code.focus();
    };

    const name = h('input', { type: 'text', id: 'authenticator-name', maxlength: '50', required: true, placeholder: '例如：王小明的手機' });
    const add = h('button', { class: 'btn', type: 'submit', text: s.enabled ? '新增驗證器' : '開始設定' });
    const addForm = h('form', { class: 'stack', novalidate: true },
      h('div', { class: 'field' }, h('label', { for: 'authenticator-name', text: '驗證器的名稱' }), name,
        h('span', { class: 'hint', text: '主機沒有使用者帳號，所以每位管理員各登記一個自己的驗證器，任何一個都能通過。名稱用來辨認是誰的。' })),
      h('div', { class: 'row' }, add));
    addForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const label = name.value.trim();
      if (!label) {
        name.focus();
        return;
      }
      add.disabled = true;
      try {
        if (s.enabled && !s.suspended) await askCode('新增驗證器', '請先以現有的驗證器確認。', '下一步', (body) => enroll(label, body));
        else await enroll(label, {});
      } catch (e) {
        if (e.status !== 401) toast(e.message);
      }
      add.disabled = false;
    });

    const state2 = s.suspended ? h('span', { class: 'chip warn', text: '已暫停' }) : s.enabled ? h('span', { class: 'chip ok', text: '已啟用' }) : h('span', { class: 'chip', text: '未啟用' });
    const parts = [subtabs('twostep'), h('div', { class: 'row' }, state2, h('span', { class: 'spacer' }), refreshButton())];
    if (s.suspended && s.enabled) parts.push(banner('warn', '部署設定讓主機暫時不要求驗證碼', '請在這裡移除遺失的驗證器或停用後重新設定，完成後刪除 FD_TOTP_DISABLED（PHP 是 totp_disabled）設定。'));
    clear(panel).append(card('兩步驟驗證', '啟用後，登入網頁管理、把裝置配對成管理員、建立管理員配對碼、匯出與查看個資，除了原本的方式，還要驗證器 App 的驗證碼。已經配對的 App 與駕駛、檢視者的配對不受影響。', ...parts,
      s.enabled ? table(['驗證器', '新增時間', '最近使用', ''], s.authenticators.map((a) => h('tr', null,
        h('td', { text: a.label }), h('td', { class: 'num opt', text: fmtTime(a.createdAt) }), h('td', { class: 'nowrap', title: fmtTime(a.lastUsedAt), text: fmtAgo(a.lastUsedAt) }),
        h('td', null, h('button', {
          class: 'btn danger small', type: 'button', text: '移除', 'aria-label': `移除 ${a.label}`, disabled: s.authenticators.length === 1,
          title: s.authenticators.length === 1 ? '最後一個驗證器不能移除；不再使用時請停用兩步驟驗證' : null,
          onclick: () => guarded('移除驗證器', `移除「${a.label}」之後，它的驗證碼不能再使用。`, '移除', `admin/totp/authenticators/${encodeURIComponent(a.id)}/remove`, '已移除'),
        })))), '') : null),
    card(s.enabled ? '新增驗證器' : '啟用', null, addForm));
    if (!s.enabled) return;

    /** 需要驗證碼的管理操作。 */
    async function guarded(title, text, okLabel, path, done, after) {
      const run = async (body) => {
        const r = await call('POST', path, body);
        toast(done, 'ok');
        if (after) setTimeout(() => after(r), 0);
      };
      if (s.suspended) {
        if (!window.confirm(text)) return;
        await run({}).catch((e) => toast(e.message));
      } else if (!(await askCode(title, text, okLabel, run, true))) {
        return;
      }
      if (!after) refresh();
    }
    panel.append(card('恢復碼', `還有 ${s.recoveryCodesLeft} 組可以使用。重新產生後，舊的恢復碼全部失效。`,
      h('div', { class: 'row' }, h('button', { class: 'btn ghost', type: 'button', text: '重新產生恢復碼', onclick: () => guarded('重新產生恢復碼', '舊的恢復碼會全部失效。', '重新產生', 'admin/totp/recovery-codes', '已重新產生', async (r) => { await showRecoveryCodes(r.recoveryCodes); refresh(); }) }))),
    card('停用', '停用後移除全部驗證器與恢復碼，登入時只需要配對碼。',
      h('div', { class: 'row' }, h('button', { class: 'btn danger', type: 'button', text: '停用兩步驟驗證', onclick: () => guarded('停用兩步驟驗證', '停用後，登入網頁管理只需要管理員的配對碼。', '停用', 'admin/totp/disable', '已停用') }))));
  }

  const VIEWS = {
    twostep: viewTwoStep, sessions: viewSessions, health: viewHealth, overview: viewOverview, devices: viewDevices, codes: viewCodes, locations: viewLocations, reports: viewReports,
    history: viewHistory, audit: viewAudit, settings: viewSettings,
  };

  boot();
})();
