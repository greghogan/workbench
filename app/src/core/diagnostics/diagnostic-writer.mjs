// Generated from diagnostic-writer.mts; edit the TypeScript source.
class BoundedDiagnosticWriter {
  constructor(output, notice, limit = 65536) {
    this.output = output;
    this.notice = notice;
    this.limit = limit;
    output.on("error", this.error);
  }
  output;
  notice;
  limit;
  omitted = 0;
  failure;
  pending = 0;
  disposed = false;
  error = (error) => {
    this.failure ??= error;
  };
  written = (error) => {
    if (error) this.error(error);
    if (!this.disposed && this.output.writableLength === 0) this.flushOmissions();
  };
  write(text) {
    if (this.failure) return false;
    if (this.output.writableLength && this.output.writableLength + Buffer.byteLength(text) > this.limit) {
      this.omitted++;
      this.pending++;
      return false;
    }
    try {
      this.output.write(text, this.written);
      return true;
    } catch (error) {
      this.failure ??= error;
      return false;
    }
  }
  flushOmissions(final = false) {
    if (!this.pending || this.failure) return;
    const omitted = this.pending;
    if (final) {
      try {
        this.output.write(this.notice(omitted));
        this.pending = 0;
      } catch (error) {
        this.failure ??= error;
      }
    } else if (!this.output.writableLength) {
      this.pending = 0;
      this.write(this.notice(omitted));
    }
  }
  dispose() {
    this.output.removeListener("error", this.error);
    this.disposed = true;
  }
}
export {
  BoundedDiagnosticWriter
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImRpYWdub3N0aWMtd3JpdGVyLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgdHlwZSB7IFdyaXRhYmxlIH0gZnJvbSBcIm5vZGU6c3RyZWFtXCI7XG5cbi8qKiBBIGJvdW5kZWQgb2JzZXJ2YXRpb25hbCBzaW5rOiBvbmUgb21pc3Npb24gbm90aWNlIGFmdGVyIGRyYWluLCB3aXRoIGZhaWx1cmVzIGF2YWlsYWJsZSB0byBpdHMgb3duZXIuICovXG5leHBvcnQgY2xhc3MgQm91bmRlZERpYWdub3N0aWNXcml0ZXIge1xuICBvbWl0dGVkID0gMDtcbiAgZmFpbHVyZTogdW5rbm93bjtcbiAgcHJpdmF0ZSBwZW5kaW5nID0gMDtcbiAgcHJpdmF0ZSBkaXNwb3NlZCA9IGZhbHNlO1xuICBwcml2YXRlIHJlYWRvbmx5IGVycm9yID0gKGVycm9yOiB1bmtub3duKSA9PiB7XG4gICAgdGhpcy5mYWlsdXJlID8/PSBlcnJvcjtcbiAgfTtcbiAgcHJpdmF0ZSByZWFkb25seSB3cml0dGVuID0gKGVycm9yPzogRXJyb3IgfCBudWxsKSA9PiB7XG4gICAgaWYgKGVycm9yKSB0aGlzLmVycm9yKGVycm9yKTtcbiAgICBpZiAoIXRoaXMuZGlzcG9zZWQgJiYgdGhpcy5vdXRwdXQud3JpdGFibGVMZW5ndGggPT09IDApIHRoaXMuZmx1c2hPbWlzc2lvbnMoKTtcbiAgfTtcbiAgY29uc3RydWN0b3IoXG4gICAgcHJpdmF0ZSByZWFkb25seSBvdXRwdXQ6IFdyaXRhYmxlLFxuICAgIHByaXZhdGUgcmVhZG9ubHkgbm90aWNlOiAob21pdHRlZDogbnVtYmVyKSA9PiBzdHJpbmcsXG4gICAgcHJpdmF0ZSByZWFkb25seSBsaW1pdCA9IDY1NTM2LFxuICApIHtcbiAgICBvdXRwdXQub24oXCJlcnJvclwiLCB0aGlzLmVycm9yKTtcbiAgfVxuICB3cml0ZSh0ZXh0OiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICBpZiAodGhpcy5mYWlsdXJlKSByZXR1cm4gZmFsc2U7XG4gICAgLy8gQSBzaW5nbGUgZGlhZ25vc3RpYyBtYXkgZXhjZWVkIGEgdmVyeSBzbWFsbCBxdWV1ZSBidWRnZXQuIE5ldmVyIGFwcGVuZFxuICAgIC8vIGFub3RoZXIgcmVjb3JkIG92ZXIgYnVkZ2V0LiBDb21wbGV0aW9uIGFsc28gZmlyZXMgYmVsb3cgdGhlIHN0cmVhbSBoaWdoLXdhdGVyIG1hcmsuXG4gICAgaWYgKHRoaXMub3V0cHV0LndyaXRhYmxlTGVuZ3RoICYmIHRoaXMub3V0cHV0LndyaXRhYmxlTGVuZ3RoICsgQnVmZmVyLmJ5dGVMZW5ndGgodGV4dCkgPiB0aGlzLmxpbWl0KSB7XG4gICAgICB0aGlzLm9taXR0ZWQrKztcbiAgICAgIHRoaXMucGVuZGluZysrO1xuICAgICAgcmV0dXJuIGZhbHNlO1xuICAgIH1cbiAgICB0cnkge1xuICAgICAgdGhpcy5vdXRwdXQud3JpdGUodGV4dCwgdGhpcy53cml0dGVuKTtcbiAgICAgIHJldHVybiB0cnVlO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICB0aGlzLmZhaWx1cmUgPz89IGVycm9yO1xuICAgICAgcmV0dXJuIGZhbHNlO1xuICAgIH1cbiAgfVxuICBmbHVzaE9taXNzaW9ucyhmaW5hbCA9IGZhbHNlKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLnBlbmRpbmcgfHwgdGhpcy5mYWlsdXJlKSByZXR1cm47XG4gICAgY29uc3Qgb21pdHRlZCA9IHRoaXMucGVuZGluZztcbiAgICBpZiAoZmluYWwpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIHRoaXMub3V0cHV0LndyaXRlKHRoaXMubm90aWNlKG9taXR0ZWQpKTtcbiAgICAgICAgdGhpcy5wZW5kaW5nID0gMDtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIHRoaXMuZmFpbHVyZSA/Pz0gZXJyb3I7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmICghdGhpcy5vdXRwdXQud3JpdGFibGVMZW5ndGgpIHtcbiAgICAgIHRoaXMucGVuZGluZyA9IDA7XG4gICAgICB0aGlzLndyaXRlKHRoaXMubm90aWNlKG9taXR0ZWQpKTtcbiAgICB9XG4gIH1cbiAgZGlzcG9zZSgpOiB2b2lkIHtcbiAgICB0aGlzLm91dHB1dC5yZW1vdmVMaXN0ZW5lcihcImVycm9yXCIsIHRoaXMuZXJyb3IpO1xuICAgIHRoaXMuZGlzcG9zZWQgPSB0cnVlO1xuICB9XG59XG4iXSwibWFwcGluZ3MiOiI7QUFHTyxNQUFNLHdCQUF3QjtBQUFBLEVBWW5DLFlBQ21CLFFBQ0EsUUFDQSxRQUFRLE9BQ3pCO0FBSGlCO0FBQ0E7QUFDQTtBQUVqQixXQUFPLEdBQUcsU0FBUyxLQUFLLEtBQUs7QUFBQSxFQUMvQjtBQUFBLEVBTG1CO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQWRuQixVQUFVO0FBQUEsRUFDVjtBQUFBLEVBQ1EsVUFBVTtBQUFBLEVBQ1YsV0FBVztBQUFBLEVBQ0YsUUFBUSxDQUFDLFVBQW1CO0FBQzNDLFNBQUssWUFBWTtBQUFBLEVBQ25CO0FBQUEsRUFDaUIsVUFBVSxDQUFDLFVBQXlCO0FBQ25ELFFBQUksTUFBTyxNQUFLLE1BQU0sS0FBSztBQUMzQixRQUFJLENBQUMsS0FBSyxZQUFZLEtBQUssT0FBTyxtQkFBbUIsRUFBRyxNQUFLLGVBQWU7QUFBQSxFQUM5RTtBQUFBLEVBUUEsTUFBTSxNQUF1QjtBQUMzQixRQUFJLEtBQUssUUFBUyxRQUFPO0FBR3pCLFFBQUksS0FBSyxPQUFPLGtCQUFrQixLQUFLLE9BQU8saUJBQWlCLE9BQU8sV0FBVyxJQUFJLElBQUksS0FBSyxPQUFPO0FBQ25HLFdBQUs7QUFDTCxXQUFLO0FBQ0wsYUFBTztBQUFBLElBQ1Q7QUFDQSxRQUFJO0FBQ0YsV0FBSyxPQUFPLE1BQU0sTUFBTSxLQUFLLE9BQU87QUFDcEMsYUFBTztBQUFBLElBQ1QsU0FBUyxPQUFPO0FBQ2QsV0FBSyxZQUFZO0FBQ2pCLGFBQU87QUFBQSxJQUNUO0FBQUEsRUFDRjtBQUFBLEVBQ0EsZUFBZSxRQUFRLE9BQWE7QUFDbEMsUUFBSSxDQUFDLEtBQUssV0FBVyxLQUFLLFFBQVM7QUFDbkMsVUFBTSxVQUFVLEtBQUs7QUFDckIsUUFBSSxPQUFPO0FBQ1QsVUFBSTtBQUNGLGFBQUssT0FBTyxNQUFNLEtBQUssT0FBTyxPQUFPLENBQUM7QUFDdEMsYUFBSyxVQUFVO0FBQUEsTUFDakIsU0FBUyxPQUFPO0FBQ2QsYUFBSyxZQUFZO0FBQUEsTUFDbkI7QUFBQSxJQUNGLFdBQVcsQ0FBQyxLQUFLLE9BQU8sZ0JBQWdCO0FBQ3RDLFdBQUssVUFBVTtBQUNmLFdBQUssTUFBTSxLQUFLLE9BQU8sT0FBTyxDQUFDO0FBQUEsSUFDakM7QUFBQSxFQUNGO0FBQUEsRUFDQSxVQUFnQjtBQUNkLFNBQUssT0FBTyxlQUFlLFNBQVMsS0FBSyxLQUFLO0FBQzlDLFNBQUssV0FBVztBQUFBLEVBQ2xCO0FBQ0Y7IiwibmFtZXMiOltdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL2RpYWdub3N0aWNzL2RpYWdub3N0aWMtd3JpdGVyLm1qcyJ9
